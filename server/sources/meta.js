// Title metadata from Cinemeta, used for title-based searches.
import { fetchJson, memo } from '../http.js';
import { HOUR } from './util.js';

export const getMeta = memo(12 * HOUR, async (type, imdbId) => {
  try {
    const data = await fetchJson(`https://v3-cinemeta.strem.io/meta/${type}/${imdbId}.json`, { timeout: 6000 });
    return data?.meta || null;
  } catch {
    return null;
  }
});
