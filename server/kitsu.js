// Anime: Stremio anime catalogs (e.g. the Kitsu addon) use ids like
// "kitsu:7442" (movie) or "kitsu:7442:5" (episode 5). Torrent sources speak
// IMDb, so the id is mapped through the Kitsu addon's meta, which carries
// imdb_id and, per episode, imdbSeason/imdbEpisode. No mapping = no streams.
import { fetchJson } from './http.js';

const BASE = process.env.KITSU_META_URL || 'https://anime-kitsu.strem.fun';
const DAY = 24 * 3600_000;

export const isKitsuId = (id) => /^kitsu:\d+(?::\d+)?$/.test(id);

async function meta(kitsuId) {
  for (const type of ['series', 'movie']) {
    try {
      const data = await fetchJson(`${BASE}/meta/${type}/kitsu:${kitsuId}.json`, { ttl: DAY, timeout: 4000 });
      if (data?.meta) return data.meta;
    } catch {
      // try the other type
    }
  }
  return null;
}

/** "kitsu:ID[:EP]" -> { type, id } in IMDb form ("tt..." or "tt...:S:E"), or null. */
export async function kitsuToImdb(id) {
  const [, kid, ep] = id.split(':');
  const m = await meta(kid);
  const imdb = m?.imdb_id || m?.imdbId;
  if (!m || !/^tt\d+$/.test(imdb || '')) return null;
  if (!ep) {
    const videos = Array.isArray(m.videos) ? m.videos : [];
    // A single-video entry is a movie; a series id without an episode can't be played.
    if (m.type === 'movie' || videos.length <= 1) return { type: 'movie', id: imdb };
    return null;
  }
  const n = Number(ep);
  const v = (m.videos || []).find((x) => x.id === id || Number(x.episode) === n);
  if (!v) return null;
  const season = Number(v?.imdbSeason ?? 1);
  const episode = Number(v?.imdbEpisode ?? n);
  const vImdb = /^tt\d+$/.test(v?.imdb_id || '') ? v.imdb_id : imdb;
  if (!season || !episode) return null;
  return { type: 'series', id: `${vImdb}:${season}:${episode}` };
}
