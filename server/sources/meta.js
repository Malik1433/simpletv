// Title metadata from Cinemeta, used for title-based searches.
import { fetchJson, memo } from '../http.js';
import { HOUR } from './util.js';

// Cinemeta sometimes supplies the international title without the original.
const originalTitles = new Map([
  ['tt0018770', 'La Chute de la maison Usher'],
  ['tt0018737', 'Die Büchse der Pandora'],
]);

export const getMeta = memo(HOUR / 12, async (type, imdbId) => {
  try {
    const data = await fetchJson(`https://v3-cinemeta.strem.io/meta/${type}/${imdbId}.json`, { timeout: 6000, ttl: 0 });
    const meta = data?.meta;
    if (!meta || (meta.imdb_id && meta.imdb_id !== imdbId)) return null;
    const original = type === 'movie' && originalTitles.get(imdbId);
    return original ? { ...meta, aliases: [...new Set([...(Array.isArray(meta.aliases) ? meta.aliases : []), original])] } : meta;
  } catch {
    return null;
  }
}, value => Boolean(value?.name));
