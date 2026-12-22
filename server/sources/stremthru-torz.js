// StremThru Torz public Stremio stream scraper.
import { fetchJson } from '../http.js';
import { HOUR, parseSizeText } from './util.js';

function extractHash(s) {
  if (/^[a-f0-9]{40}$/i.test(String(s?.infoHash || ''))) return String(s.infoHash).toLowerCase();
  const hay = `${s?.url || ''} ${s?.behaviorHints?.bingeGroup || ''}`;
  const m = hay.match(/\b([a-f0-9]{40})\b/i);
  return m ? m[1].toLowerCase() : '';
}

async function search(type, id) {
  const base = (process.env.STREMTHRU_TORZ_URL || 'https://stremthru.13377001.xyz/stremio/torz').replace(/\/+$/, '');
  const data = await fetchJson(`${base}/stream/${type}/${encodeURIComponent(id)}.json`, {
    ttl: HOUR,
    timeout: 4500,
    headers: { 'user-agent': 'Mozilla/5.0' },
  });
  return (data?.streams || [])
    .map((s) => {
      const infoHash = extractHash(s);
      if (!infoHash) return null;
      const text = String(s.description || s.title || '');
      const lines = text.split('\n');
      const sizeMatch = text.match(/💾\s*([\d.]+\s*(?:TB|GB|MB|KB))/i);
      const seedMatch = text.match(/👤\s*(\d+)/);
      return {
        infoHash,
        title: s.behaviorHints?.filename || lines[0] || '',
        size: Number(s.behaviorHints?.videoSize) || (sizeMatch ? parseSizeText(sizeMatch[1]) : 0),
        seeders: seedMatch ? Number(seedMatch[1]) : 0,
        source: 'StremThru',
      };
    })
    .filter(Boolean);
}

export default {
  id: 'stremthru-torz',
  byImdb: true,
  tasks: (ctx) => [{ label: 'stremthru-torz', run: () => search(ctx.type, ctx.id) }],
};
