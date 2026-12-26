// Built-in discovery catalogs served directly from DebridCore (Cinemeta catalogs with 1h cache).
import { fetchJson } from './http.js';

const HOUR = 60 * 60_000;
const BASE = 'https://cinemeta-catalogs.strem.io/top/catalog';

export const DISCOVERY_CATALOGS = [
  { type: 'movie', id: 'dc-trending-movies', name: 'DebridCore · Trending Movies', extra: [{ name: 'skip' }] },
  { type: 'series', id: 'dc-trending-series', name: 'DebridCore · Trending Series', extra: [{ name: 'skip' }] },
  { type: 'movie', id: 'dc-new-movies', name: 'DebridCore · New Movies', extra: [{ name: 'skip' }] },
  { type: 'series', id: 'dc-new-series', name: 'DebridCore · New Series', extra: [{ name: 'skip' }] },
];

const CATALOG_MAP = {
  'dc-trending-movies': { type: 'movie', catalog: 'top' },
  'dc-trending-series': { type: 'series', catalog: 'top' },
  'dc-new-movies': { type: 'movie', catalog: 'year' },
  'dc-new-series': { type: 'series', catalog: 'year' },
};

const cache = new Map(); // url -> { metas, exp }

export function isDiscoveryCatalog(id) {
  return Object.hasOwn(CATALOG_MAP, String(id || ''));
}

export async function fetchDiscoveryCatalog(id, { skip = 0 } = {}) {
  const entry = CATALOG_MAP[String(id || '')];
  if (!entry) return { metas: [] };
  const safeSkip = Number.isFinite(Number(skip)) && Number(skip) > 0 ? Math.floor(Number(skip)) : 0;
  const suffix = safeSkip > 0 ? `/skip=${safeSkip}.json` : '.json';
  const url = `${BASE}/${entry.type}/${entry.catalog}${suffix}`;
  const hit = cache.get(url);
  if (hit && hit.exp > Date.now()) return { metas: hit.metas };
  try {
    const data = await fetchJson(url, { timeout: 5000, headers: { accept: 'application/json' } });
    const metas = Array.isArray(data?.metas) ? data.metas : [];
    if (cache.size >= 100) cache.delete(cache.keys().next().value);
    cache.set(url, { metas, exp: Date.now() + HOUR });
    return { metas };
  } catch {
    return { metas: [] };
  }
}
