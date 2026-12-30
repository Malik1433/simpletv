// Helpers shared by source plugins.
import { inc, observe } from '../metrics.js';
import { log } from '../log.js';

export const HOUR = 3600_000;

export function decodeXml(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

export function parseSizeText(str) {
  const m = String(str || '').match(/([\d.]+)\s*(TB|GB|MB|KB)/i);
  if (!m) return 0;
  const n = parseFloat(m[1]);
  const unit = m[2].toUpperCase();
  const mult = unit === 'TB' ? 1024 ** 4 : unit === 'GB' ? 1024 ** 3 : unit === 'MB' ? 1024 ** 2 : 1024;
  return Math.round(n * mult);
}

/** Keep a Stremio stream's top line as releaseTitle only when it is a pack/release name, not metadata. */
export function pickReleaseTitle(filename, topLine) {
  if (!filename || !topLine) return undefined;
  if (/[💾👤⚙️]/.test(topLine)) return undefined;
  if (/^(?:sub(?:s|titles?)?|cc|audio)\s*:/i.test(topLine) || /^🎧/.test(topLine)) return undefined;
  if (filename.toLowerCase().startsWith(topLine.toLowerCase())) return undefined;
  if (!/[\p{L}\p{N}]{2}/u.test(topLine)) return undefined;
  return topLine;
}

/** Search variants of a title, e.g. "Pushpa: The Rule - Part 2" -> ["Pushpa The Rule Part 2", "Pushpa 2"]. */
export function titleVariants(name) {
  const out = new Set();
  const base = String(name || '').replace(/[:–—-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (base) {
    out.add(base);
    if (/\s*&\s*/.test(base)) out.add(base.replace(/\s*&\s*/g, ' and ').replace(/\s+/g, ' ').trim());
  }
  const partMatch = String(name || '').match(/^([^:–—-]+).*?\bpart\s*(\d+)\b/i);
  if (partMatch) out.add(`${partMatch[1].trim()} ${partMatch[2]}`);
  return [...out];
}

export const norm = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();

/** Run a source task; a failure is logged and counts as "no results". */
export async function settle(label, run, sourceId = label) {
  const started = Date.now();
  try {
    const out = await run();
    inc(`source.${sourceId}.ok`);
    return out;
  } catch (err) {
    if (err?.code === 'SEARCH_COOLDOWN') return [];
    inc(`source.${sourceId}.fail`);
    log.warn(`[scraper:${label}] ${err.message}`);
    return [];
  } finally {
    observe(`source.${sourceId}`, Date.now() - started);
  }
}

const guards = new Map();
const TRANSIENT_STATUSES = new Set([429, 500, 502, 503, 504, 520, 522, 524]);
const TRANSIENT_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET']);

function isTransientError(err) {
  const code = err?.code || err?.cause?.code;
  return Boolean(
    err?.transient === true ||
    TRANSIENT_STATUSES.has(err?.status) ||
    TRANSIENT_CODES.has(code) ||
    err?.name === 'AbortError' ||
    err?.name === 'TimeoutError',
  );
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Per-host concurrency limiter, polite gap spacer, and exponential 429/timeout cooldown guard. */
export function createHostGuard(
  hostId,
  { maxConcurrent = 1, minGapMs = 150, baseCooldownMs = 60_000, maxCooldownMs = 300_000, now = Date.now } = {},
) {
  let active = 0;
  const queue = [];
  let lastSuccessAt = 0;
  let lastFailureAt = 0;
  let cooldownUntil = 0;
  let strikes = 0;

  const throwCooldown = () => {
    if (cooldownUntil - now() > 0) {
      inc('source.cooldown_skip');
      const err = new Error(`${hostId} cooling down`);
      err.code = 'SEARCH_COOLDOWN';
      throw err;
    }
  };

  const guard = {
    async run(fn, { bypass = false } = {}) {
      if (bypass) return fn();
      throwCooldown();
      if (active >= maxConcurrent) {
        await new Promise((resolve) => queue.push(resolve));
      }
      active++;
      try {
        throwCooldown();
        if (minGapMs > 0 && lastSuccessAt > 0) {
          const wait = lastSuccessAt + minGapMs - now();
          if (wait > 0) {
            await sleep(wait);
            throwCooldown();
          }
        }
        const result = await fn();
        strikes = 0;
        lastSuccessAt = now();
        return result;
      } catch (err) {
        if (isTransientError(err)) {
          lastFailureAt = now();
          strikes = Math.min(strikes + 1, 6);
          const backoff = Math.min(maxCooldownMs, baseCooldownMs * (2 ** (strikes - 1)));
          const waitMs = Math.min(maxCooldownMs * 2, Math.max(backoff, Number(err?.retryAfterMs) || 0));
          cooldownUntil = now() + waitMs;
        }
        throw err;
      } finally {
        active--;
        const next = queue.shift();
        if (next) next();
      }
    },
    state() {
      return {
        cooldownSec: Math.max(0, Math.ceil((cooldownUntil - now()) / 1000)),
        strikes,
      };
    },
    details() {
      return {
        cooldownSec: Math.max(0, Math.ceil((cooldownUntil - now()) / 1000)),
        strikes,
        lastSuccessAt: lastSuccessAt || null,
        lastFailureAt: lastFailureAt || null,
      };
    },
    reset() {
      cooldownUntil = 0;
      strikes = 0;
      lastSuccessAt = 0;
      lastFailureAt = 0;
    },
  };

  if (hostId) guards.set(hostId, guard);
  return guard;
}

export function hostGuardSnapshot() {
  const out = {};
  for (const [id, g] of guards) {
    const s = g.state();
    if (s.cooldownSec > 0) out[id] = s;
  }
  return out;
}

export function hostGuardStates() {
  const out = {};
  for (const [id, g] of guards) {
    out[id] = g.details();
  }
  return out;
}

export function resetHostGuards() {
  for (const g of guards.values()) g.reset();
}
