// Torrents-CSV search, by title.
import { fetchJson, hasCached } from '../http.js';
import { HOUR, createHostGuard } from './util.js';

const guard = createHostGuard('torrentscsv', { maxConcurrent: 1, minGapMs: 300, baseCooldownMs: 90_000, maxCooldownMs: 600_000 });

async function search(query) {
  const url = `https://torrents-csv.com/service/search?q=${encodeURIComponent(query)}&size=50`;
  const data = await guard.run(
    () => fetchJson(url, {
      ttl: HOUR,
      timeout: 2500,
      headers: { 'user-agent': 'Mozilla/5.0' },
    }),
    { bypass: hasCached(url) },
  );
  return (data?.torrents || [])
    .filter((t) => t.infohash)
    .map((t) => ({
      infoHash: String(t.infohash).toLowerCase(),
      title: t.name || '',
      size: Number(t.size_bytes) || 0,
      seeders: Number(t.seeders) || 0,
      source: 'TorrentsCSV',
    }));
}

export default {
  id: 'torrentscsv',
  tasks(ctx) {
    if (ctx.type === 'movie') return ctx.movieQueries.map((q) => ({ label: 'tcsv', run: () => search(q) }));
    if (!ctx.name) return [];
    return [{ label: 'tcsv', run: () => search(ctx.episodeQuery) }];
  },
};
