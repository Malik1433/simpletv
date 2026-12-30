// SolidTorrents search (good Indian/regional coverage), by title.
import { fetchJson, hasCached } from '../http.js';
import { HOUR, createHostGuard } from './util.js';

const guard = createHostGuard('solidtorrents', { maxConcurrent: 1, minGapMs: 500, baseCooldownMs: 90_000, maxCooldownMs: 600_000 });

async function search(query) {
  const url = `https://solidtorrents.to/api/v1/search?q=${encodeURIComponent(query)}&category=Video&limit=50`;
  const data = await guard.run(
    () => fetchJson(url, {
      ttl: HOUR,
      timeout: 2800,
      headers: { 'user-agent': 'Mozilla/5.0' },
    }),
    { bypass: hasCached(url) },
  );
  return (data?.results || [])
    .filter((t) => t.infohash)
    .map((t) => ({
      infoHash: String(t.infohash).toLowerCase(),
      title: t.title || '',
      size: Number(t.size) || 0,
      seeders: Number(t.swarm?.seeders ?? t.seeders) || 0,
      source: 'SolidTorrents',
    }));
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
