// Jackett / Prowlarr (any Torznab API) run by the server owner.
// TORZNAB_URLS = comma-separated Torznab endpoints with their apikey, e.g.
//   http://jackett:9117/api/v2.0/indexers/all/results/torznab/api?apikey=XXXX
//   http://prowlarr:9696/1/api?apikey=XXXX
// These are the owner's own settings (may point at the LAN), not user input,
// so they skip the SSRF guard. The URL holds a key: it is never logged.
import { HOUR, decodeXml as decode, noteSourceCacheHit, traceHttpExecution } from './util.js';
import { getIndexersRuntimeConfig } from '../billing.js';

function tag(xml, name) {
  const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? decode(m[1]).trim() : '';
}

function attrs(xml) {
  const out = {};
  for (const m of xml.matchAll(/<(?:torznab|newznab):attr\s+name="([^"]+)"\s+value="([^"]*)"\s*\/?>/gi)) out[m[1].toLowerCase()] = decode(m[2]);
  return out;
}

/** Torznab RSS -> torrents. Items without an info hash (and no magnet) are skipped. */
export function parseTorznab(xml, label = 'Torznab') {
  const items = String(xml || '').match(/<item>[\s\S]*?<\/item>/gi) || [];
  const out = [];
  for (const it of items) {
    const a = attrs(it);
    let h = (a.infohash || '').toLowerCase();
    if (!h) {
      const magnet = a.magneturl || tag(it, 'link') || (it.match(/url="(magnet:[^"]+)"/i) || [])[1] || '';
      const m = decode(magnet).match(/btih:([a-f0-9]{40})/i);
      if (m) h = m[1].toLowerCase();
    }
    if (!/^[a-f0-9]{40}$/.test(h)) continue;
    out.push({
      infoHash: h,
      title: tag(it, 'title'),
      size: Number(a.size || tag(it, 'size')) || Number((it.match(/length="(\d+)"/) || [])[1]) || 0,
      seeders: Number(a.seeders) || 0,
      source: label,
    });
  }
  return out;
}

const cache = new Map();

export function clearTorznabCache() {
  cache.clear();
}

async function query(endpoint, params) {
  const url = new URL(endpoint);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') url.searchParams.set(k, v);
  const key = url.toString();
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now()) {
    noteSourceCacheHit();
    return hit.value;
  }
  return traceHttpExecution(async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    try {
      const res = await fetch(url, { signal: ctrl.signal, headers: { accept: 'application/rss+xml, application/xml, text/xml' } });
      if (!res.ok) throw new Error(`Torznab HTTP ${res.status}`);
      const text = await res.text();
      cache.set(key, { value: text, exp: Date.now() + HOUR });
      if (cache.size > 500) cache.delete(cache.keys().next().value);
      return text;
    } finally {
      clearTimeout(timer);
    }
  });
}

export function endpoints() {
  return String(process.env.TORZNAB_URLS || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^https?:\/\//i.test(s));
}

function withApiKey(rawUrl, apiKey) {
  if (!apiKey) return rawUrl;
  try {
    const u = new URL(rawUrl);
    u.searchParams.set('apikey', apiKey);
    return u.toString();
  } catch {
    return rawUrl;
  }
}

export function configuredEndpoints() {
  const out = [];
  const seen = new Set();
  for (const raw of endpoints()) {
    if (seen.has(raw)) continue;
    seen.add(raw);
    const name = /prowlarr|:9696/i.test(raw) ? 'Prowlarr' : /jackett|:9117/i.test(raw) ? 'Jackett' : 'Torznab';
    out.push({ url: raw, name });
  }
  const stored = getIndexersRuntimeConfig().torznab || [];
  for (const entry of stored) {
    if (!entry?.url || !/^https?:\/\//i.test(entry.url)) continue;
    const url = withApiKey(entry.url, entry.apiKey);
    if (seen.has(url)) continue;
    seen.add(url);
    out.push({ url, name: entry.name || 'Torznab' });
  }
  return out;
}

const label = (u) => {
  try {
    return new URL(u).hostname;
  } catch {
    return 'torznab';
  }
};

export default {
  id: 'torznab',
  tasks: (ctx) =>
    configuredEndpoints().flatMap(({ url: ep, name }) => {
      const imdb = ctx.imdbId;
      const run =
        ctx.type === 'movie'
          ? async () => {
              const byId = parseTorznab(await query(ep, { t: 'movie', imdbid: imdb }), name);
              if (byId.length) return byId;
              return parseTorznab(await query(ep, { t: 'search', q: ctx.movieQueries[0] || ctx.name }), name);
            }
          : async () => {
              const byId = parseTorznab(await query(ep, { t: 'tvsearch', imdbid: imdb, season: Number(ctx.season), ep: Number(ctx.episode) }), name);
              if (byId.length) return byId;
              return parseTorznab(await query(ep, { t: 'search', q: ctx.episodeQuery }), name);
            };
      return [{ label: `torznab:${label(ep)}`, run }];
    }),
};
