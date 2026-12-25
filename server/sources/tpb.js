// The Pirate Bay through apibay, by IMDb id and by title.
import { fetchJson, hasCached } from '../http.js';
import { HOUR, createHostGuard } from './util.js';

const guard = createHostGuard('tpb', { maxConcurrent: 1, minGapMs: 180, baseCooldownMs: 60_000, maxCooldownMs: 300_000 });

async function search(query) {
  const url = `https://apibay.org/q.php?q=${encodeURIComponent(query)}&cat=200`;
  const data = await guard.run(() => fetchJson(url, { ttl: HOUR, timeout: 3500 }), { bypass: hasCached(url) });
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

function dedupeTasks(items) {
  const seen = new Set();
  return items.filter((item) => {
    const k = String(item.query || '').trim().toLowerCase();
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  }).map(({ label, query }) => ({ label, run: () => search(query) }));
}

export default {
  id: 'tpb',
  tasks(ctx) {
    if (ctx.type === 'movie') {
      const items = [
        { label: 'tpb', query: ctx.imdbId },
        ...ctx.movieQueries.map((query) => ({ label: 'tpb-title', query })),
      ];
      if (ctx.name) {
        items.push({ label: 'tpb-de', query: `${ctx.name} German` });
        items.push({ label: 'tpb-hi', query: `${ctx.name} Hindi` });
      }
      return dedupeTasks(items);
    }
    if (!ctx.name) return [];
    return dedupeTasks([
      { label: 'tpb', query: ctx.episodeQuery },
      { label: 'tpb-pack', query: ctx.seasonQuery },
      { label: 'tpb-de', query: `${ctx.name} German` },
      { label: 'tpb-hi', query: `${ctx.name} Hindi` },
    ]);
  },
};
