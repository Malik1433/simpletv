// TheRarBG JSON API scraper (movies/series by IMDb + targeted German & Hindi queries).
import { fetchJson, hasCached } from '../http.js';
import { HOUR, createHostGuard } from './util.js';

const guard = createHostGuard('therarbg', { maxConcurrent: 2, minGapMs: 100, baseCooldownMs: 60_000, maxCooldownMs: 300_000 });

export function parseTheRarbg(data) {
  const rows = Array.isArray(data?.results) ? data.results : [];
  return rows
    .filter((r) => /^[a-f0-9]{40}$/i.test(String(r?.h || '')) && r?.n)
    .map((r) => ({
      infoHash: String(r.h).toLowerCase(),
      title: String(r.n),
      size: Number(r.s) || 0,
      seeders: Number(r.se) || 0,
      source: 'TheRarBG',
    }));
}

async function search(query) {
  const url = `https://therarbg.to/get-posts/keywords:${encodeURIComponent(query)}/?format=json`;
  const data = await guard.run(
    () => fetchJson(url, {
      ttl: HOUR,
      timeout: 4500,
      headers: { 'user-agent': 'Mozilla/5.0' },
    }),
    { bypass: hasCached(url) },
  );
  return parseTheRarbg(data);
}

export default {
  id: 'therarbg',
  byImdb: true,
  tasks(ctx) {
    const out = [];
    if (ctx.type === 'movie') {
      if (ctx.imdbId?.startsWith('tt')) out.push({ label: 'therarbg', run: () => search(ctx.imdbId) });
      if (ctx.name) {
        out.push({ label: 'therarbg-de', run: () => search(`${ctx.name} German`) });
        out.push({ label: 'therarbg-hi', run: () => search(`${ctx.name} Hindi`) });
      }
      return out;
    }
    if (!ctx.name) return out;
    out.push({ label: 'therarbg-ep', run: () => search(ctx.episodeQuery) });
    out.push({ label: 'therarbg-ep-de', run: () => search(`${ctx.episodeQuery} German`) });
    out.push({ label: 'therarbg-season-de', run: () => search(`${ctx.seasonQuery} German`) });
    out.push({ label: 'therarbg-hi', run: () => search(`${ctx.name} Hindi`) });
    return out;
  },
};
