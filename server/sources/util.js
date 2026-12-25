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

/** Search variants of a title, e.g. "Pushpa: The Rule - Part 2" -> ["Pushpa The Rule Part 2", "Pushpa 2"]. */
export function titleVariants(name) {
  const out = new Set();
  const base = String(name || '').replace(/[:–—-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (base) out.add(base);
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
