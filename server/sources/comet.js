// Comet public Stremio stream scraper.
import { fetchJson } from '../http.js';
import { HOUR, parseSizeText, pickReleaseTitle } from './util.js';

function extractHash(s) {
  if (/^[a-f0-9]{40}$/i.test(String(s?.infoHash || ''))) return String(s.infoHash).toLowerCase();
  const m = String(s?.url || '').match(/\b([a-f0-9]{40})\b/i);
  return m ? m[1].toLowerCase() : '';
}

async function search(type, id) {
  const base = (process.env.COMET_URL || 'https://comet.elfhosted.com').replace(/\/+$/, '');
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
      const filename = s.behaviorHints?.filename || '';
      const topLine = (lines[0] || '').trim();
      const releaseTitle = pickReleaseTitle(filename, topLine);
      return {
        infoHash,
        title: filename || topLine,
        ...(releaseTitle ? { releaseTitle } : {}),
        size: Number(s.behaviorHints?.videoSize) || (sizeMatch ? parseSizeText(sizeMatch[1]) : 0),
        seeders: seedMatch ? Number(seedMatch[1]) : 0,
        source: 'Comet',
      };
    })
    .filter(Boolean);
}

export default {
  id: 'comet',
  byImdb: true,
  tasks: (ctx) => (process.env.COMET_URL ? [{ label: 'comet', run: () => search(ctx.type, ctx.id) }] : []),
};
