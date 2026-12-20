import { accountTag } from '../account-tag.js';
// TorBox Search API: torrents for an IMDb id, with TorBox's cache status, using
// the viewer's own TorBox key. Results are per user and are never saved to the
// shared database (TorBox's terms forbid collecting its data).
// Response shape: { success, data: { torrents: [{ hash, raw_title, title, size, last_known_seeders, cached }] } }

import { fetchJson } from '../http.js';
import { createLimiter } from '../ratelimit.js';

const BASE = 'https://search-api.torbox.app';
const limiter = createLimiter({ capacity: 60, perMs: 60_000 });

async function search(ctx) {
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
  if (data && data.success === false) throw new Error(data.detail || data.error || 'TorBox search error');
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
