// Zilean DMM hashlist instance, looked up by IMDb id (+ season/episode).
import { fetchJson } from '../http.js';
import { HOUR } from './util.js';

async function search(imdbId, season, episode) {
  const qs = new URLSearchParams({ ImdbId: imdbId });
  if (season != null) qs.set('Season', String(season));
  if (episode != null) qs.set('Episode', String(episode));
  const data = await fetchJson(`https://zileanfortheweebs.midnightignite.me/dmm/filtered?${qs}`, {
    ttl: HOUR,
    timeout: 3500,
    headers: { 'user-agent': 'Mozilla/5.0' },
  });
  if (!Array.isArray(data)) return [];
  return data
    .filter((t) => t.info_hash && !t.trash)
    .map((t) => ({
      infoHash: String(t.info_hash).toLowerCase(),
      title: t.raw_title || t.parsed_title || '',
      size: Number(t.size) || 0,
      seeders: 1,
      source: 'Zilean',
    }));
}

export default {
  id: 'zilean',
  byImdb: true,
  tasks: (ctx) => [{ label: 'zilean', run: () => search(ctx.imdbId, ctx.season, ctx.episode) }],
};
