// Title metadata from Cinemeta, used for title-based searches.
import { fetchJson, memo } from '../http.js';
import { HOUR } from './util.js';

export const getMeta = memo(HOUR / 12, async (type, imdbId) => {
  try {
    const data = await fetchJson(`https://v3-cinemeta.strem.io/meta/${type}/${imdbId}.json`, { timeout: 6000, ttl: 0 });
    return data?.meta || null;
  } catch {
    return null;
  }
}, value => Boolean(value?.name));
