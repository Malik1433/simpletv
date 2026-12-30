// Helpers shared by source plugins.
import { AsyncLocalStorage } from 'node:async_hooks';
import { inc, observe } from '../metrics.js';
import { log } from '../log.js';

export const HOUR = 3600_000;
const SAFE_PUBLIC_SOURCE_ID = /^[a-z0-9][a-z0-9_-]*$/i;
const sourceTrace = new AsyncLocalStorage();

export function noteSourceCacheHit(ms = 0) {
  const ctx = sourceTrace.getStore();
  if (ctx) ctx.cacheHitRecords.push(Math.max(0, ms));
}

export async function awaitCoalesced(promise) {
  const ctx = sourceTrace.getStore();
  if (!ctx) return promise;
  const t0 = Date.now();
  try {
    const out = await promise;
    ctx.coalescedRecords.push({ ms: Math.max(0, Date.now() - t0), ok: true });
    return out;
  } catch (err) {
    if (err?.code !== 'SEARCH_COOLDOWN') {
      ctx.coalescedRecords.push({ ms: Math.max(0, Date.now() - t0), ok: false });
    }
    throw err;
  }
}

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

function recordQueueWaits(sourceId, queueWaits) {
  for (const w of queueWaits) {
    if (w > 0) {
      inc(`source.${sourceId}.queue_wait`);
      observe(`source.${sourceId}.queue_wait`, w);
    }
  }
}

function recordCooldownSkips(sourceId, skips) {
  if (!skips.length) return;
  inc(`source.${sourceId}.cooldown_skip`, skips.length);
  for (const ms of skips) {
    observe(`source.${sourceId}.cooldown_skip`, ms);
  }
}

function recordCacheHits(sourceId, hits) {
  if (!hits.length) return;
  inc(`source.${sourceId}.cache_hit`, hits.length);
  for (const ms of hits) {
    observe(`source.${sourceId}.cache_hit`, ms);
  }
}

function recordCoalesced(sourceId, records) {
  if (!records.length) return;
  inc(`source.${sourceId}.coalesced`, records.length);
  for (const { ms } of records) {
    observe(`source.${sourceId}.coalesced`, ms);
  }
}

function recordAttempts(sourceId, attemptRecords, fallbackMs, fallbackOk, allowFallback) {
  if (attemptRecords.length > 0) {
    inc(`source.${sourceId}.attempts`, attemptRecords.length);
    for (const { ms, ok } of attemptRecords) {
      inc(`source.${sourceId}.${ok ? 'upstream_ok' : 'upstream_fail'}`);
      observe(`source.${sourceId}`, ms);
      observe(`source.${sourceId}.upstream`, ms);
      observe(`source.${sourceId}.${ok ? 'ok' : 'fail'}`, ms);
    }
  } else if (allowFallback) {
    inc(`source.${sourceId}.attempts`, 1);
    inc(`source.${sourceId}.${fallbackOk ? 'upstream_ok' : 'upstream_fail'}`);
    observe(`source.${sourceId}`, fallbackMs);
    observe(`source.${sourceId}.upstream`, fallbackMs);
    observe(`source.${sourceId}.${fallbackOk ? 'ok' : 'fail'}`, fallbackMs);
  }
}

/** Run a source task; a failure is logged and counts as "no results". */
export async function settle(label, run, sourceId = label) {
  const ctx = {
    sourceId,
    attemptRecords: [], // { ms, ok }
    queueWaits: [], // ms
    cacheHitRecords: [], // ms
    coalescedRecords: [], // { ms, ok }
    cooldownSkipRecords: [], // ms
  };
  const started = Date.now();
  return sourceTrace.run(ctx, async () => {
    try {
      const out = await run();
      const totalMs = Math.max(0, Date.now() - started);
      inc(`source.${sourceId}.ok`);
      recordQueueWaits(sourceId, ctx.queueWaits);
      recordCooldownSkips(sourceId, ctx.cooldownSkipRecords);
      recordCacheHits(sourceId, ctx.cacheHitRecords);
      recordCoalesced(sourceId, ctx.coalescedRecords);
      const allowFallback =
        ctx.cacheHitRecords.length === 0 &&
        ctx.coalescedRecords.length === 0 &&
        ctx.cooldownSkipRecords.length === 0;
      recordAttempts(sourceId, ctx.attemptRecords, totalMs, true, allowFallback);
      return out;
    } catch (err) {
      const totalMs = Math.max(0, Date.now() - started);
      recordQueueWaits(sourceId, ctx.queueWaits);
      if (err?.code === 'SEARCH_COOLDOWN') {
        if (ctx.cooldownSkipRecords.length === 0) {
          inc('source.cooldown_skip');
          ctx.cooldownSkipRecords.push(totalMs);
        }
        recordCooldownSkips(sourceId, ctx.cooldownSkipRecords);
        recordCacheHits(sourceId, ctx.cacheHitRecords);
        recordCoalesced(sourceId, ctx.coalescedRecords);
        recordAttempts(sourceId, ctx.attemptRecords, totalMs, false, false);
        return [];
      }
      recordCooldownSkips(sourceId, ctx.cooldownSkipRecords);
      recordCacheHits(sourceId, ctx.cacheHitRecords);
      recordCoalesced(sourceId, ctx.coalescedRecords);
      inc(`source.${sourceId}.fail`);
      const allowFallback =
        ctx.cacheHitRecords.length === 0 &&
        ctx.coalescedRecords.length === 0 &&
        ctx.cooldownSkipRecords.length === 0;
      recordAttempts(sourceId, ctx.attemptRecords, totalMs, false, allowFallback);
      log.warn(`[scraper:${label}] ${err.message}`);
      return [];
    }
  });
}

const guards = new Map(); // hostId -> { guard, publicSourceId, exposeInHealth }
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
  {
    maxConcurrent = 1,
    minGapMs = 150,
    baseCooldownMs = 60_000,
    maxCooldownMs = 300_000,
    now = () => Date.now(),
    publicSourceId = null,
    exposeInHealth = true,
  } = {},
) {
  let active = 0;
  const queue = [];
  let lastSuccessAt = 0;
  let lastFailureAt = 0;
  let cooldownUntil = 0;
  let strikes = 0;
  const errLabel = publicSourceId || (!exposeInHealth ? 'private-source' : hostId);

  const throwCooldown = (ctx, enteredAt) => {
    if (cooldownUntil - now() > 0) {
      inc('source.cooldown_skip');
      if (ctx) ctx.cooldownSkipRecords.push(Math.max(0, Date.now() - enteredAt));
      const err = new Error(`${errLabel} cooling down`);
      err.code = 'SEARCH_COOLDOWN';
      throw err;
    }
  };

  const guard = {
    async run(fn, { bypass = false } = {}) {
      if (bypass) return fn();
      const ctx = sourceTrace.getStore();
      const enteredAt = Date.now();
      throwCooldown(ctx, enteredAt);
      let queueWaitMs = 0;
      if (active >= maxConcurrent) {
        const qStart = Date.now();
        await new Promise((resolve) => queue.push(resolve));
        queueWaitMs += Math.max(0, Date.now() - qStart);
      }
      active++;
      try {
        throwCooldown(ctx, enteredAt);
        if (minGapMs > 0 && lastSuccessAt > 0) {
          const wait = lastSuccessAt + minGapMs - now();
          if (wait > 0) {
            const gStart = Date.now();
            await sleep(wait);
            queueWaitMs += Math.max(0, Date.now() - gStart);
            throwCooldown(ctx, enteredAt);
          }
        }
        if (queueWaitMs > 0 && ctx) ctx.queueWaits.push(queueWaitMs);
        const fnStart = Date.now();
        try {
          const result = await fn();
          if (ctx) ctx.attemptRecords.push({ ms: Math.max(0, Date.now() - fnStart), ok: true });
          strikes = 0;
          lastSuccessAt = now();
          return result;
        } catch (err) {
          if (ctx) ctx.attemptRecords.push({ ms: Math.max(0, Date.now() - fnStart), ok: false });
          throw err;
        }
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

  if (hostId) guards.set(hostId, { guard, publicSourceId, exposeInHealth });
  return guard;
}

function aggregatePublicGuards() {
  const groups = new Map();
  for (const [hostId, meta] of guards) {
    if (meta.exposeInHealth === false) continue;
    const groupId = meta.publicSourceId || hostId;
    if (!SAFE_PUBLIC_SOURCE_ID.test(groupId)) continue;
    let list = groups.get(groupId);
    if (!list) groups.set(groupId, (list = []));
    list.push(meta.guard.details());
  }
  const out = {};
  for (const [groupId, detailsList] of groups) {
    const used = detailsList.filter((d) => d.cooldownSec > 0 || d.lastSuccessAt || d.lastFailureAt);
    const cooling = used.filter((d) => d.cooldownSec > 0);
    out[groupId] = {
      cooldownSec: cooling.length ? Math.max(...cooling.map((d) => d.cooldownSec)) : 0,
      strikes: used.length ? Math.max(...used.map((d) => d.strikes)) : 0,
      lastSuccessAt: Math.max(0, ...used.map((d) => d.lastSuccessAt || 0)) || null,
      lastFailureAt: Math.max(0, ...used.map((d) => d.lastFailureAt || 0)) || null,
      partialCooldown: cooling.length > 0 && cooling.length < used.length,
      allCooldown: cooling.length > 0 && cooling.length === used.length,
    };
  }
  return out;
}

export function hostGuardSnapshot() {
  const all = aggregatePublicGuards();
  const out = {};
  for (const [id, s] of Object.entries(all)) {
    if (s.cooldownSec > 0) out[id] = { cooldownSec: s.cooldownSec, strikes: s.strikes };
  }
  return out;
}

export function hostGuardStates() {
  return aggregatePublicGuards();
}

export function resetHostGuards() {
  for (const meta of guards.values()) meta.guard.reset();
}
