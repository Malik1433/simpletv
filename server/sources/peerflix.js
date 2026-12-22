// Peerflix public Stremio stream scraper (Spanish, Latino, English, Multi).
import { fetchJson } from '../http.js';
import { HOUR, parseSizeText } from './util.js';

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
      return {
        infoHash: String(s.infoHash).toLowerCase(),
        title: s.behaviorHints?.filename || lines[0] || '',
        size: Number(s.sizebytes) || Number(s.behaviorHints?.videoSize) || (sizeMatch ? parseSizeText(sizeMatch[1]) : 0),
        seeders: Number(s.seed) || (seedMatch ? Number(seedMatch[1]) : 0),
        source: 'Peerflix',
        ...(audioLabels.length ? { audioLabels: [...new Set(audioLabels)] } : {}),
      };
    });
}

async function search(type, id) {
  try {
    const data = await fetchJson(`https://peerflix.mov/stream/${type}/${encodeURIComponent(id)}.json`, {
      ttl: HOUR,
      timeout: 4000,
      headers: { 'user-agent': 'Mozilla/5.0' },
    });
    return parsePeerflixStreams(data?.streams);
  } catch (err) {
    if (err.status === 404) return [];
    throw err;
  }
}

export default {
  id: 'peerflix',
  byImdb: true,
  tasks: (ctx) => [{ label: 'peerflix', run: () => search(ctx.type, ctx.id) }],
};
