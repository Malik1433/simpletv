// Built-in discovery catalogs (Cinemeta) and optional regional/streaming catalogs (TMDB).
import { fetchJson } from './http.js';
import { getTmdbRuntimeConfig } from './billing.js';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const BASE = 'https://cinemeta-catalogs.strem.io/top/catalog';
const TMDB_BASE = 'https://api.themoviedb.org/3';
const TMDB_IMG = 'https://image.tmdb.org/t/p';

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

// Free TMDB watch provider IDs (Germany region): Netflix=8, Prime Video=9, Disney+=337, Apple TV+=350.
export const TMDB_CATALOGS = [
  { type: 'movie', id: 'dc-de-movies', name: 'DebridCore · Germany Top Movies', extra: [{ name: 'skip' }] },
  { type: 'series', id: 'dc-de-series', name: 'DebridCore · Germany Top Series', extra: [{ name: 'skip' }] },
  { type: 'movie', id: 'dc-hi-movies', name: 'DebridCore · Bollywood & Hindi Movies', extra: [{ name: 'skip' }] },
  { type: 'series', id: 'dc-hi-series', name: 'DebridCore · Hindi & Urdu Series', extra: [{ name: 'skip' }] },
  { type: 'movie', id: 'dc-netflix-movies', name: 'DebridCore · Netflix Movies (DE)', extra: [{ name: 'skip' }] },
  { type: 'series', id: 'dc-netflix-series', name: 'DebridCore · Netflix Series (DE)', extra: [{ name: 'skip' }] },
  { type: 'movie', id: 'dc-prime-movies', name: 'DebridCore · Prime Video Movies (DE)', extra: [{ name: 'skip' }] },
  { type: 'series', id: 'dc-prime-series', name: 'DebridCore · Prime Video Series (DE)', extra: [{ name: 'skip' }] },
  { type: 'movie', id: 'dc-disney-movies', name: 'DebridCore · Disney+ Movies (DE)', extra: [{ name: 'skip' }] },
  { type: 'series', id: 'dc-apple-series', name: 'DebridCore · Apple TV+ Series (DE)', extra: [{ name: 'skip' }] },
];

export const TMDB_CATALOG_IDS = TMDB_CATALOGS.map((c) => c.id);

const TMDB_QUERY_MAP = {
  'dc-de-movies': { media: 'movie', params: { region: 'DE', watch_region: 'DE', language: 'de-DE', sort_by: 'popularity.desc' } },
  'dc-de-series': { media: 'tv', params: { watch_region: 'DE', language: 'de-DE', sort_by: 'popularity.desc' } },
  'dc-hi-movies': { media: 'movie', params: { with_original_language: 'hi', language: 'en-US', sort_by: 'popularity.desc' } },
  'dc-hi-series': { media: 'tv', params: { with_original_language: 'hi|ur', language: 'en-US', sort_by: 'popularity.desc' } },
  'dc-netflix-movies': { media: 'movie', params: { watch_region: 'DE', with_watch_providers: '8', language: 'de-DE', sort_by: 'popularity.desc' } },
  'dc-netflix-series': { media: 'tv', params: { watch_region: 'DE', with_watch_providers: '8', language: 'de-DE', sort_by: 'popularity.desc' } },
  'dc-prime-movies': { media: 'movie', params: { watch_region: 'DE', with_watch_providers: '9', language: 'de-DE', sort_by: 'popularity.desc' } },
  'dc-prime-series': { media: 'tv', params: { watch_region: 'DE', with_watch_providers: '9', language: 'de-DE', sort_by: 'popularity.desc' } },
  'dc-disney-movies': { media: 'movie', params: { watch_region: 'DE', with_watch_providers: '337', language: 'de-DE', sort_by: 'popularity.desc' } },
  'dc-apple-series': { media: 'tv', params: { watch_region: 'DE', with_watch_providers: '350', language: 'de-DE', sort_by: 'popularity.desc' } },
};

const cache = new Map(); // url -> { metas, exp }
const tmdbCatalogCache = new Map(); // `${id}:${page}` -> { metas, exp }
const tmdbToImdbCache = new Map(); // `${media}:${tmdbId}` -> { imdbId, exp }

const setBounded = (map, k, v, max) => {
  if (map.size >= max) map.delete(map.keys().next().value);
  map.set(k, v);
};

export function isDiscoveryCatalog(id) {
  return Object.hasOwn(CATALOG_MAP, String(id || ''));
}

export function isTmdbCatalog(id) {
  return Object.hasOwn(TMDB_QUERY_MAP, String(id || ''));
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
    setBounded(cache, url, { metas, exp: Date.now() + HOUR }, 100);
    return { metas };
  } catch {
    return { metas: [] };
  }
}

async function tmdbFetch(pathname, params, apiKey) {
  const isBearer = apiKey.includes('.') || apiKey.length > 50;
  const url = new URL(`${TMDB_BASE}${pathname}`);
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
  }
  const headers = { accept: 'application/json' };
  if (isBearer) headers.authorization = `Bearer ${apiKey}`;
  else url.searchParams.set('api_key', apiKey);
  return fetchJson(url.toString(), { timeout: 5000, headers });
}

async function resolveImdbId(media, tmdbId, apiKey) {
  const key = `${media}:${tmdbId}`;
  const hit = tmdbToImdbCache.get(key);
  if (hit && hit.exp > Date.now()) return hit.imdbId;
  try {
    const data = await tmdbFetch(`/${media}/${tmdbId}/external_ids`, {}, apiKey);
    const raw = String(data?.imdb_id || '').trim();
    const imdbId = /^tt\d+$/.test(raw) ? raw : '';
    setBounded(tmdbToImdbCache, key, { imdbId, exp: Date.now() + DAY }, 5000);
    return imdbId;
  } catch {
    return '';
  }
}

export async function fetchTmdbCatalog(id, { skip = 0 } = {}) {
  const def = TMDB_QUERY_MAP[String(id || '')];
  if (!def) return { metas: [] };
  const { apiKey } = getTmdbRuntimeConfig();
  if (!apiKey) return { metas: [] };
  const safeSkip = Number.isFinite(Number(skip)) && Number(skip) > 0 ? Math.floor(Number(skip)) : 0;
  const page = Math.floor(safeSkip / 20) + 1;
  const cacheKey = `${id}:${page}`;
  const hit = tmdbCatalogCache.get(cacheKey);
  if (hit && hit.exp > Date.now()) return { metas: hit.metas };
  try {
    const data = await tmdbFetch(`/discover/${def.media}`, { ...def.params, page }, apiKey);
    const results = Array.isArray(data?.results) ? data.results.slice(0, 20) : [];
    const stremioType = def.media === 'tv' ? 'series' : 'movie';
    const metas = [];
    for (let i = 0; i < results.length; i += 8) {
      const batch = results.slice(i, i + 8);
      const resolved = await Promise.all(
        batch.map(async (item) => {
          if (!item?.id) return null;
          const imdbId = await resolveImdbId(def.media, item.id, apiKey);
          if (!imdbId) return null;
          const date = item.release_date || item.first_air_date || '';
          const rating = Number(item.vote_average);
          return {
            id: imdbId,
            type: stremioType,
            name: String(item.title || item.name || item.original_title || item.original_name || '').trim(),
            ...(item.poster_path ? { poster: `${TMDB_IMG}/w500${item.poster_path}` } : {}),
            ...(item.backdrop_path ? { background: `${TMDB_IMG}/w1280${item.backdrop_path}` } : {}),
            ...(item.overview ? { description: String(item.overview) } : {}),
            ...(date ? { releaseInfo: String(date).slice(0, 4) } : {}),
            ...(Number.isFinite(rating) && rating > 0 ? { imdbRating: rating.toFixed(1) } : {}),
          };
        }),
      );
      for (const m of resolved) if (m && m.name) metas.push(m);
    }
    setBounded(tmdbCatalogCache, cacheKey, { metas, exp: Date.now() + HOUR }, 100);
    return { metas };
  } catch {
    return { metas: [] };
  }
}
