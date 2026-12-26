// Peerflix public Stremio stream scraper (Spanish, Latino, English, Multi).
import { fetchJson, hasCached } from '../http.js';
import { HOUR, parseSizeText, createHostGuard, pickReleaseTitle } from './util.js';

const guard = createHostGuard('peerflix', { maxConcurrent: 1, minGapMs: 150, baseCooldownMs: 60_000, maxCooldownMs: 300_000 });

const FLAG_LANG = [
  ['🇪🇸', 'Spanish'], ['🇲🇽', 'Latino'], ['🇬🇧', 'English'], ['🇺🇸', 'English'],
  ['🇫🇷', 'French'], ['🇮🇹', 'Italian'], ['🇩🇪', 'German'], ['🇵🇹', 'Portuguese'],
  ['🇧🇷', 'Portuguese'], ['🇷🇺', 'Russian'], ['🇯🇵', 'Japanese'], ['🇰🇷', 'Korean'],
];

export function parsePeerflixStreams(streams) {
  return (Array.isArray(streams) ? streams : [])
    .filter((s) => /^[a-f0-9]{40}$/i.test(String(s?.infoHash || '')))
    .map((s) => {
      const desc = String(s.description || s.title || '');
      const lines = desc.split('\n');
      const sizeMatch = desc.match(/💾\s*([\d.]+\s*(?:TB|GB|MB|KB))/i);
      const seedMatch = desc.match(/👤\s*(\d+)/);
      const audioLabels = FLAG_LANG.filter(([flag]) => desc.includes(flag)).map(([, label]) => label);
      const filename = s.behaviorHints?.filename || '';
      const topLine = (lines[0] || '').trim();
      const releaseTitle = pickReleaseTitle(filename, topLine);
      return {
        infoHash: String(s.infoHash).toLowerCase(),
        title: filename || topLine,
        ...(releaseTitle ? { releaseTitle } : {}),
        size: Number(s.sizebytes) || Number(s.behaviorHints?.videoSize) || (sizeMatch ? parseSizeText(sizeMatch[1]) : 0),
        seeders: Number(s.seed) || (seedMatch ? Number(seedMatch[1]) : 0),
        source: 'Peerflix',
        ...(audioLabels.length ? { audioLabels: [...new Set(audioLabels)] } : {}),
      };
    });
}

async function search(type, id) {
  const url = `https://addon.peerflix.mov/stream/${type}/${encodeURIComponent(id)}.json`;
  return guard.run(async () => {
    try {
      const data = await fetchJson(url, {
        ttl: HOUR,
        timeout: 4000,
        headers: { 'user-agent': 'Mozilla/5.0' },
      });
      return parsePeerflixStreams(data?.streams);
    } catch (err) {
      if (err.status === 404) return [];
      throw err;
    }
  }, { bypass: hasCached(url) });
}

export default {
  id: 'peerflix',
  byImdb: true,
  tasks: (ctx) => [{ label: 'peerflix', run: () => search(ctx.type, ctx.id) }],
};
