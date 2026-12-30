// TorrentsDB public Stremio stream scraper (high-yield: 1TamilMV, TGx, 1337x, RARBG).
import { fetchJson, hasCached } from '../http.js';
import { HOUR, parseSizeText, createHostGuard, pickReleaseTitle } from './util.js';

const guard = createHostGuard('torrentsdb', { maxConcurrent: 1, minGapMs: 1000, baseCooldownMs: 120_000, maxCooldownMs: 900_000 });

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
      const filename = s.behaviorHints?.filename || '';
      const topLine = (lines[0] || '').trim();
      const releaseTitle = pickReleaseTitle(filename, topLine);
      return {
        infoHash: String(s.infoHash).toLowerCase(),
        title: filename || topLine,
        ...(releaseTitle ? { releaseTitle } : {}),
        size: Number(s.behaviorHints?.videoSize) || (sizeMatch ? parseSizeText(sizeMatch[1]) : 0),
        seeders: seedMatch ? Number(seedMatch[1]) : 0,
        source: tracker ? `TorrentsDB|${tracker}` : 'TorrentsDB',
      };
    });
}

async function search(type, id) {
  const url = `https://torrentsdb.com/stream/${type}/${encodeURIComponent(id)}.json`;
  const data = await guard.run(
    () => fetchJson(url, {
      ttl: HOUR,
      timeout: 3000,
      headers: { 'user-agent': 'Mozilla/5.0' },
    }),
    { bypass: hasCached(url) },
  );
  return parseTorrentsDbStreams(data?.streams);
}

export default {
  id: 'torrentsdb',
  byImdb: true,
  tasks: (ctx) => [{ label: 'torrentsdb', run: () => search(ctx.type, ctx.id) }],
};
