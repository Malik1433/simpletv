// Knaben meta-search (TPB, 1337x, Nyaa and more), by title.
import { fetchJson, memo } from '../http.js';
import { createHostGuard } from './util.js';

const guard = createHostGuard('knaben', { maxConcurrent: 1, minGapMs: 300, baseCooldownMs: 90_000, maxCooldownMs: 300_000 });

const search = memo(15 * 60_000, async (query) => {
  const data = await guard.run(async () => {
    try {
      return await fetchJson('https://api.knaben.org/v1', {
        method: 'POST',
        ttl: 0,
        timeout: 2500,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ search_type: '100%', search_field: 'title', query, order_by: 'seeders', order_direction: 'desc', size: 100, hide_unsafe: true, hide_xxx: true }),
      });
    } catch (err) {
      if (err?.status === 405) err.transient = true;
      throw err;
    }
  });
  return (data?.hits || [])
    .filter((t) => t.hash)
    .map((t) => ({
      infoHash: t.hash.toLowerCase(),
      title: t.title,
      size: Number(t.bytes) || 0,
      seeders: Number(t.seeders) || 0,
      source: 'Knaben',
    }));
});

export function clearKnabenCache() {
  search.clear();
}

export default {
  id: 'knaben',
  tasks(ctx) {
    if (ctx.type === 'movie') {
      const tasks = ctx.movieQueries.map((q) => ({ label: 'knaben', run: () => search(q) }));
      if (ctx.name) {
        tasks.push({ label: 'knaben-de', run: () => search(`${ctx.name} German`) });
        tasks.push({ label: 'knaben-hi', run: () => search(`${ctx.name} Hindi`) });
      }
      return tasks;
    }
    if (!ctx.name) return [];
    const tasks = [
      { label: 'knaben', run: () => search(ctx.episodeQuery) },
      { label: 'knaben-pack', run: () => search(ctx.seasonQuery) },
      { label: 'knaben-de', run: () => search(`${ctx.name} German`) },
      { label: 'knaben-hi', run: () => search(`${ctx.name} Hindi`) },
    ];
    if (ctx.aliasEpisodeQueries?.length) {
      tasks.push({ label: 'knaben-alias', run: () => search(ctx.aliasEpisodeQueries[0]) });
    }
    return tasks;
  },
};
