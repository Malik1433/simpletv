import { accountTag } from '../account-tag.js';
// TorBox Search API: torrents for an IMDb id, with TorBox's cache status, using
// the viewer's own TorBox key. Results are per user and are never saved to the
// shared database (TorBox's terms forbid collecting its data).
// Response shape: { success, data: { torrents: [{ hash, raw_title, title, size, last_known_seeders, cached }] } }

import { fetchJson } from '../http.js';
import { matchesTitle } from '../content-match.js';
import { matchesEpisode } from '../parse.js';
import { inc } from '../metrics.js';
import { createLimiter } from '../ratelimit.js';
import { registerNzb } from './newznab.js';

const BASE = process.env.TORBOX_SEARCH_API_BASE || 'https://search-api.torbox.app';
const limiter = createLimiter({ capacity: 60, perMs: 60_000 });

// Only share concurrent work for the same account and content. Never store results.
const pending = new Map();
const failures = new Map();

function reason(err) {
  if (err?.code === 'RATE_LIMITED') return 'local_limit';
  if ([401, 403, 404, 422, 429, 503].includes(err?.status)) return 'http_' + err.status;
  if (err?.status >= 500) return 'http_5xx';
  if (err?.status >= 400) return 'http_4xx';
  if (['AbortError', 'TimeoutError'].includes(err?.name)) return 'timeout';
  if (err?.code === 'INVALID_RESPONSE') return 'invalid_response';
  if (err?.code === 'PROVIDER_ERROR') return 'provider_error';
  if (err?.cause?.code === 'ENOTFOUND' || err?.cause?.code === 'EAI_AGAIN') return 'dns';
  return 'network';
}

function search(ctx) {
  const account = accountTag('torbox', ctx.user.key);
  const id = JSON.stringify([account, ctx.type, ctx.imdbId, ctx.season, ctx.episode]);
  if (pending.has(id)) {
    inc('torbox_search.coalesced');
    return pending.get(id);
  }
  if (failures.get(account)?.until > Date.now()) {
    inc('torbox_search.skipped');
    return Promise.reject(Object.assign(new Error('Search cooling down'), { code: 'SEARCH_COOLDOWN' }));
  }
  const task = request(ctx).then(rows => {
    failures.delete(account);
    return rows;
  }).catch(err => {
    const category = reason(err);
    inc('torbox_search.error.' + category);
    const now = Date.now();
    const prev = failures.get(account);
    const count = prev && now - prev.at < 60_000 ? prev.count + 1 : 1;
    const duration = [401, 403, 429].includes(err?.status) ? 60_000 : count >= 2 ? 30_000 : 0;
    if (failures.size >= 5000 && !prev) failures.delete(failures.keys().next().value);
    failures.set(account, { at: now, count, until: Math.max(prev?.until || 0, now + duration) });
    // Do not log request URLs, tokens or provider response text.
    throw new Error('TorBox Search ' + category);
  }).finally(() => pending.delete(id));
  pending.set(id, task);
  return task;
}

// Only a DNS failure activates account-library search. This is a separate
// service from global IMDb search. Never retry auth or rate failures there.
let retryGlobalAt = 0;
export function torboxSearchMode() {
  return Date.now() < retryGlobalAt ? 'library-fallback' : 'global';
}

async function library(ctx) {
  const query = String(ctx.name || '').trim().split(/\s+/).slice(0,10).join(' ').slice(0,200);
  if (!query) return [];
  inc('torbox_search.library_attempts');
  const qs = new URLSearchParams({ query, cached: 'true', limit: '50', files: 'false' });
  qs.append('type', 'torrent');
  if (ctx.user?.usenetEnabled) qs.append('type', 'usenet');
  const result = await fetchJson('https://api.torbox.app/v1/api/downloads/search?' + qs, {
    headers: { authorization: 'Bearer ' + ctx.user.key }, timeout: 1500,
  });
  if (result?.success === false) throw Object.assign(new Error(), {code:'PROVIDER_ERROR'});
  const rows = result?.data;
  if (!Array.isArray(rows)) throw Object.assign(new Error(), {code:'INVALID_RESPONSE'});
  const meta = ctx.meta || {name: ctx.name};
  const found = [];
  for (const t of rows) {
    if (!t?.name || !matchesTitle(t.name, meta, ctx.type)) continue;
    if (ctx.type === 'series' && !matchesEpisode(t.name, ctx.season, ctx.episode)) continue;
    if (t.download_type === 'torrent' && /^[a-f0-9]{40}$/i.test(t.hash)) {
      found.push({infoHash:t.hash.toLowerCase(), title:t.name, size:Number(t.size)||0,
        seeders:0, source:'TorBox Library', scope:'user'});
    } else if (ctx.user?.usenetEnabled && t.download_type === 'usenet' && /^[a-f0-9]{32}$/i.test(t.hash)) {
      const nzbHash = t.hash.toLowerCase();
      found.push({kind:'usenet', nzbHash, infoHash:nzbHash, title:t.name, size:Number(t.size)||0,
        seeders:0, source:'TorBox Library', scope:'user', tbCached:true});
    }
  }
  inc('torbox_search.library_ok');
  return found;
}

async function request(ctx) {
  const key = ctx.user.key;
  const tag = accountTag('torbox', key);
  await limiter.acquire(tag, { message: 'TorBox search limit reached' });
  if (torboxSearchMode() === 'library-fallback') return library(ctx);
  try {
    return await globalSearch(ctx);
  } catch (err) {
    if (reason(err) !== 'dns' || !ctx.name) throw err;
    inc('torbox_search.global_dns_failures');
    retryGlobalAt = Date.now() + 15 * 60_000;
    return library(ctx);
  }
}

async function globalSearch(ctx) {
  const key = ctx.user.key;
  const qs = new URLSearchParams({ check_cache: 'true', check_owned: 'false', metadata: 'false' });
  if (ctx.type === 'series') {
    qs.set('season', String(Number(ctx.season)));
    qs.set('episode', String(Number(ctx.episode)));
  }
  const reqOpts = { headers: { authorization: `Bearer ${key}` }, timeout: 4000 };
  const usenetPromise = ctx.user?.usenetEnabled
    ? fetchJson(`${BASE}/usenet/imdb_id:${ctx.imdbId}?${qs}`, reqOpts).catch(() => null)
    : Promise.resolve(null);
  const [data, usenetData] = await Promise.all([
    fetchJson(`${BASE}/torrents/imdb_id:${ctx.imdbId}?${qs}`, reqOpts),
    usenetPromise,
  ]);
  if (data && data.success === false) throw Object.assign(new Error(), { code: 'PROVIDER_ERROR' });
  if (!Array.isArray(data?.data?.torrents)) throw Object.assign(new Error(), { code: 'INVALID_RESPONSE' });
  const torrents = (data?.data?.torrents || [])
    .filter((t) => t?.hash)
    .map((t) => ({
      infoHash: String(t.hash).toLowerCase(),
      title: t.raw_title || t.title || '',
      size: Number(t.size) || 0,
      seeders: Number(t.last_known_seeders) || 0,
      source: 'TorBox',
      scope: 'user',
      ...(typeof t.cached === 'boolean' ? { tbCached: t.cached } : {}),
    }));
  const usenetRows = [];
  if (Array.isArray(usenetData?.data?.nzbs)) {
    for (const u of usenetData.data.nzbs) {
      const title = String(u?.raw_title || u?.title || '').trim();
      const nzbUrl = typeof u?.nzb === 'string' && /^https?:\/\//i.test(u.nzb) ? u.nzb.trim() : '';
      const hash = typeof u?.hash === 'string' && /^[a-f0-9]{32}$/i.test(u.hash) ? u.hash.toLowerCase() : '';
      if (!title || (!nzbUrl && !hash)) continue;
      const nzbHash = nzbUrl ? registerNzb(nzbUrl, title, hash) : hash;
      usenetRows.push({
        kind: 'usenet',
        nzbHash,
        infoHash: nzbHash,
        title,
        size: Number(u?.size) || 0,
        seeders: 0,
        source: u?.tracker ? `TorBox|${u.tracker}` : 'TorBox Usenet',
        scope: 'user',
        ...(typeof u?.cached === 'boolean' ? { tbCached: u.cached } : {}),
      });
    }
  }
  return [...torrents, ...usenetRows];
}

export default {
  id: 'torbox-search',
  perUser: true,
  tasks: (ctx) => (ctx.user?.provider === 'torbox' && ctx.user.key ? [{ label: 'torbox-search', run: () => search(ctx) }] : []),
};
