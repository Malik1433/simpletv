// Torrents-CSV search, by title.
import { fetchJson } from '../http.js';
import { HOUR } from './util.js';

async function search(query) {
  const data = await fetchJson(`https://torrents-csv.com/service/search?q=${encodeURIComponent(query)}&size=50`, {
    ttl: HOUR,
    timeout: 3500,
    headers: { 'user-agent': 'Mozilla/5.0' },
  });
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
