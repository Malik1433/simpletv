// AnimeTosho public feed scraper, looked up by IMDb number.
import { fetchJson } from '../http.js';
import { HOUR } from './util.js';

async function search(imdbId) {
  const num = String(imdbId || '').replace(/^tt/i, '');
  if (!/^\d+$/.test(num)) return [];
  const data = await fetchJson(`https://feed.animetosho.org/json?imdb=${num}`, {
    ttl: HOUR,
    timeout: 4500,
    headers: { 'user-agent': 'Mozilla/5.0' },
  });
  const items = Array.isArray(data) ? data : [];
  return items
    .filter((it) => /^[a-f0-9]{40}$/i.test(String(it?.info_hash || '')))
    .map((it) => ({
      infoHash: String(it.info_hash).toLowerCase(),
      title: String(it.title || it.torrent_name || ''),
      size: Number(it.total_size) || 0,
      seeders: Number(it.seeders) || 0,
      source: 'AnimeTosho',
    }));
}

export default {
  id: 'animetosho',
  byImdb: true,
  tasks: (ctx) => (ctx.imdbId?.startsWith('tt') ? [{ label: 'animetosho', run: () => search(ctx.imdbId) }] : []),
};
