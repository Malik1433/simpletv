// EZTV TV episodes, looked up by IMDb id.
import { fetchJson } from '../http.js';
import { HOUR } from './util.js';

async function search(imdbId, season, episode) {
  const id = imdbId.replace(/^tt/, '');
  const out = [];
  for (let page = 1; page <= 3; page++) {
    const data = await fetchJson(`https://eztvx.to/api/get-torrents?imdb_id=${id}&limit=100&page=${page}`, { ttl: HOUR });
    const list = data?.torrents || [];
    for (const t of list) {
      if (Number(t.season) === Number(season) && Number(t.episode) === Number(episode)) {
        out.push({
          infoHash: String(t.hash).toLowerCase(),
          title: t.filename || t.title,
          size: Number(t.size_bytes) || 0,
          seeders: t.seeds || 0,
          source: 'EZTV',
        });
      }
    }
    if (list.length < 100) break;
  }
  return out;
}

export default {
  id: 'eztv',
  tasks: (ctx) => (ctx.type === 'series' ? [{ label: 'eztv', run: () => search(ctx.imdbId, ctx.season, ctx.episode) }] : []),
};
