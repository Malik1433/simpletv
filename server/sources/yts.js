// YTS movies, looked up by IMDb id across mirror hosts.
import { fetchJson } from '../http.js';
import { HOUR } from './util.js';

const YTS_HOSTS = (process.env.YTS_HOSTS || 'https://movies-api.accel.li,https://yts.lt,https://yts.mx')
  .split(',')
  .map((h) => h.trim())
  .filter(Boolean);

async function search(imdbId) {
  let data = null;
  let lastErr;
  for (const host of YTS_HOSTS) {
    try {
      data = await fetchJson(`${host}/api/v2/list_movies.json?query_term=${imdbId}`, { ttl: HOUR, timeout: 6000 });
      if (data?.status === 'ok') break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (!data && lastErr) throw lastErr;
  const movies = data?.data?.movies || [];
  return movies.flatMap((m) =>
    (m.torrents || []).map((t) => ({
      infoHash: t.hash.toLowerCase(),
      title: `${m.title_long || m.title} ${t.quality} ${t.type === 'bluray' ? 'BluRay' : t.type === 'web' ? 'WEB' : t.type} ${t.video_codec || ''} YTS`.trim(),
      size: t.size_bytes || 0,
      seeders: t.seeds || 0,
      source: 'YTS',
    })),
  );
}

export default {
  id: 'yts',
  byImdb: true,
  tasks: (ctx) => (ctx.type === 'movie' ? [{ label: 'yts', run: () => search(ctx.imdbId) }] : []),
};
