// SolidTorrents search (good Indian/regional coverage), by title.
import { fetchJson } from '../http.js';
import { HOUR } from './util.js';

let cooldownUntil = 0;

async function search(query) {
  if (Date.now() < cooldownUntil) return [];
  try {
    const data = await fetchJson(`https://solidtorrents.to/api/v1/search?q=${encodeURIComponent(query)}&category=Video&limit=50`, {
      ttl: HOUR,
      timeout: 5500,
      headers: { 'user-agent': 'Mozilla/5.0' },
    });
    return (data?.results || [])
      .filter((t) => t.infohash)
      .map((t) => ({
        infoHash: String(t.infohash).toLowerCase(),
        title: t.title || '',
        size: Number(t.size) || 0,
        seeders: Number(t.swarm?.seeders ?? t.seeders) || 0,
        source: 'SolidTorrents',
      }));
  } catch (err) {
    if (err.status === 429 || err.status === 503 || err.name === 'AbortError' || err.name === 'TimeoutError') {
      cooldownUntil = Date.now() + 60_000;
      return [];
    }
    throw err;
  }
}

export default {
  id: 'solidtorrents',
  tasks(ctx) {
    if (!ctx.name) return [];
    if (ctx.type === 'movie') {
      const v = ctx.variants;
      const q = v.length > 1 ? v[1] : ctx.year ? `${v[0]} ${ctx.year}` : v[0];
      return [{ label: 'solid', run: () => search(q) }];
    }
    return [{ label: 'solid-show', run: () => search(ctx.name) }];
  },
};
