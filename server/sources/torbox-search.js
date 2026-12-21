import { accountTag } from '../account-tag.js';
// TorBox Search API: torrents for an IMDb id, with TorBox's cache status, using
// the viewer's own TorBox key. Results are per user and are never saved to the
// shared database (TorBox's terms forbid collecting its data).
// Response shape: { success, data: { torrents: [{ hash, raw_title, title, size, last_known_seeders, cached }] } }

import { fetchJson } from '../http.js';
import { inc } from '../metrics.js';
import { createLimiter } from '../ratelimit.js';

const BASE = 'https://search-api.torbox.app';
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

async function request(ctx) {
  const key = ctx.user.key;
  const tag = accountTag('torbox', key);
  await limiter.acquire(tag, { message: 'TorBox search limit reached' });
  const qs = new URLSearchParams({ check_cache: 'true', check_owned: 'false', metadata: 'false' });
  if (ctx.type === 'series') {
    qs.set('season', String(Number(ctx.season)));
    qs.set('episode', String(Number(ctx.episode)));
  }
  const data = await fetchJson(`${BASE}/torrents/imdb_id:${ctx.imdbId}?${qs}`, {
    headers: { authorization: `Bearer ${key}` },
    timeout: 4000,
  });
  if (data && data.success === false) throw Object.assign(new Error(), { code: 'PROVIDER_ERROR' });
  if (!Array.isArray(data?.data?.torrents)) throw Object.assign(new Error(), { code: 'INVALID_RESPONSE' });
  return (data?.data?.torrents || [])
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
}

export default {
  id: 'torbox-search',
  perUser: true,
  tasks: (ctx) => (ctx.user?.provider === 'torbox' && ctx.user.key ? [{ label: 'torbox-search', run: () => search(ctx) }] : []),
};
