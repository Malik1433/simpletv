// Title metadata from Cinemeta, used for title-based searches.
import { fetchJson, memo } from '../http.js';
import { HOUR } from './util.js';
import { inc } from '../metrics.js';

// Cinemeta sometimes supplies the international title without the original.
const originalTitles = new Map([
  ['tt0018770', 'La Chute de la maison Usher'],
  ['tt0018737', 'Die Büchse der Pandora'],
]);

const live = memo(HOUR / 12, async (type, imdbId) => {
  try {
    const data = await fetchJson(`https://v3-cinemeta.strem.io/meta/${type}/${imdbId}.json`, { timeout: 6000, ttl: 0 });
    const meta = data?.meta;
    if (typeof meta?.name !== 'string' || !meta.name.trim() ||
        (meta.imdb_id && meta.imdb_id !== imdbId) || (meta.id?.startsWith('tt') && meta.id !== imdbId) ||
        (meta.type && meta.type !== type)) return null;
    const original = type === 'movie' && originalTitles.get(imdbId);
    return original ? { ...meta, aliases: [...new Set([...(Array.isArray(meta.aliases) ? meta.aliases : []), original])] } : meta;
  } catch {
    return null;
  }
}, value => Boolean(value?.name));

// Store only public fields used by matching and ranking, never artwork or links.
export async function getMeta(type, imdbId, db = null) {
  if (!db?.titles) return live(type, imdbId);
  const key = type + ':' + imdbId;
  const ttl = type === 'series' ? HOUR / 12 : 6 * HOUR;
  let row;
  try {
    row = db.titles.get(key);
    if (row?.meta?.name && Date.now() - row.at < ttl) {
      inc('index.title_hit');
      return row.meta;
    }
  } catch { inc('index.read_error'); }
  const meta = await live(type, imdbId);
  if (!meta) {
    // An outdated episode list cannot establish whether a new episode exists.
    if (type === 'movie' && row?.meta?.name && Date.now() - row.at < 24 * HOUR) {
      inc('index.movie_fallback');
      return row.meta;
    }
    return null;
  }
  const {name, year, releaseInfo, country, originalTitle, aliases, videos} = meta;
  const compact = {name, year, releaseInfo, country, originalTitle,
    aliases: Array.isArray(aliases) ? aliases.filter(x => typeof x === 'string').slice(0, 40) : [],
    videos: type === 'series' && Array.isArray(videos)
      ? videos.filter(Boolean).map(({id,season,episode,released}) => ({id,season,episode,released})) : undefined};
  try {
    db.titles.put(key, compact);
  } catch { inc('index.write_error'); }
  return compact;
}
