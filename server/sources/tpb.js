// The Pirate Bay through apibay, by IMDb id and by title.
import { fetchJson } from '../http.js';
import { HOUR } from './util.js';

async function search(query) {
  const data = await fetchJson(`https://apibay.org/q.php?q=${encodeURIComponent(query)}&cat=200`, { ttl: HOUR, timeout: 3500 });
  if (!Array.isArray(data)) return [];
  return data
    .filter((t) => t.info_hash && t.info_hash !== '0000000000000000000000000000000000000000')
    .map((t) => ({
      infoHash: t.info_hash.toLowerCase(),
      title: t.name,
      size: Number(t.size) || 0,
      seeders: Number(t.seeders) || 0,
      source: 'TPB',
    }));
}

export default {
  id: 'tpb',
  tasks(ctx) {
    if (ctx.type === 'movie') {
      return [
        { label: 'tpb', run: () => search(ctx.imdbId) },
        ...ctx.movieQueries.map((q) => ({ label: 'tpb-title', run: () => search(q) })),
      ];
    }
    if (!ctx.name) return [];
    return [
      { label: 'tpb', run: () => search(ctx.episodeQuery) },
      { label: 'tpb-pack', run: () => search(ctx.seasonQuery) },
    ];
  },
};
