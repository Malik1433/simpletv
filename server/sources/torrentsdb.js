// TorrentsDB public Stremio stream scraper (high-yield: 1TamilMV, TGx, 1337x, RARBG).
import { fetchJson } from '../http.js';
import { HOUR, parseSizeText } from './util.js';

export function parseTorrentsDbStreams(streams) {
  return (Array.isArray(streams) ? streams : [])
    .filter((s) => /^[a-f0-9]{40}$/i.test(String(s?.infoHash || '')))
    .map((s) => {
      const desc = String(s.title || s.description || '');
      const lines = desc.split('\n');
      const metaLine = lines.find((l) => l.includes('💾') || l.includes('👤') || l.includes('⚙️')) || lines.at(-1) || '';
      const seedMatch = metaLine.match(/👤\s*(\d+)/);
      const sizeMatch = metaLine.match(/💾\s*([\d.]+\s*(?:TB|GB|MB|KB))/i);
      const trackerMatch = metaLine.match(/⚙️\s*([^\n]+)/);
      const tracker = trackerMatch ? trackerMatch[1].trim() : '';
      return {
        infoHash: String(s.infoHash).toLowerCase(),
        title: s.behaviorHints?.filename || lines[0] || '',
        size: Number(s.behaviorHints?.videoSize) || (sizeMatch ? parseSizeText(sizeMatch[1]) : 0),
        seeders: seedMatch ? Number(seedMatch[1]) : 0,
        source: tracker ? `TorrentsDB|${tracker}` : 'TorrentsDB',
      };
    });
}

async function search(type, id) {
  const data = await fetchJson(`https://torrentsdb.com/stream/${type}/${encodeURIComponent(id)}.json`, {
    ttl: HOUR,
    timeout: 4000,
    headers: { 'user-agent': 'Mozilla/5.0' },
  });
  return parseTorrentsDbStreams(data?.streams);
}

export default {
  id: 'torrentsdb',
  byImdb: true,
  tasks: (ctx) => [{ label: 'torrentsdb', run: () => search(ctx.type, ctx.id) }],
};
