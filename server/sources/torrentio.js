// Torrentio public streams, looked up by Stremio id.
import { fetchJson } from '../http.js';
import { HOUR, parseSizeText } from './util.js';

async function search(type, id) {
  const data = await fetchJson(`https://torrentio.strem.fun/stream/${type}/${encodeURIComponent(id)}.json`, {
    ttl: HOUR,
    timeout: 3500,
    headers: { 'user-agent': 'Mozilla/5.0' },
  });
  return (data?.streams || [])
    .filter((s) => s.infoHash)
    .map((s) => {
      const lines = String(s.title || '').split('\n');
      const metaLine = lines.find((l) => l.includes('💾') || l.includes('👤')) || '';
      const seedMatch = metaLine.match(/👤\s*(\d+)/);
      const sizeMatch = metaLine.match(/💾\s*([\d.]+\s*(?:TB|GB|MB|KB))/i);
      const FLAG_LANG = [
        ['🇩🇪', 'German'], ['🇵🇰', 'Urdu'], ['🇬🇧', 'English'], ['🇺🇸', 'English'],
        ['🇪🇸', 'Spanish'], ['🇲🇽', 'Latino'], ['🇫🇷', 'French'], ['🇮🇹', 'Italian'],
        ['🇵🇹', 'Portuguese'], ['🇧🇷', 'Portuguese'], ['🇷🇺', 'Russian'], ['🇯🇵', 'Japanese'],
        ['🇰🇷', 'Korean'], ['🇨🇳', 'Chinese'], ['🇹🇷', 'Turkish'], ['🇸🇦', 'Arabic'],
        ['🇵🇱', 'Polish'], ['🇳🇱', 'Dutch'],
      ];
      // Preserve explicit language metadata when the selected filename is
      // generic. Do not equate an Indian flag with a specific language.
      const audioLabels = lines.filter(line => !/\b(?:sub(?:s|titles?)?|cc)\b/i.test(line))
        .flatMap(line => [
          ...FLAG_LANG.filter(([flag]) => line.includes(flag)).map(([, label]) => label),
          ...(line.match(/\b(?:Multi|Dual)\s+Audio\b/gi) || []),
          ...(line.match(/^\s*(?:🎧\s*|audio\s*:\s*)(.*)$/i)?.[1]?.match(/\b(?:Hindi|Urdu|German|Deutsch|English|Tamil|Telugu|Malayalam|Kannada|Bengali|Punjabi|Marathi|Spanish|French|Italian|Portuguese|Russian|Japanese|Korean|Chinese|Turkish|Arabic)\b/gi) || []),
        ]);
      return {
        ...(audioLabels.length ? { audioLabels:[...new Set(audioLabels)] } : {}),
        infoHash: String(s.infoHash).toLowerCase(),
        title: s.behaviorHints?.filename || lines[0] || '',
        size: sizeMatch ? parseSizeText(sizeMatch[1]) : 0,
        seeders: seedMatch ? Number(seedMatch[1]) : 0,
        source: 'Torrentio',
      };
    });
}

export default {
  id: 'torrentio',
  byImdb: true,
  tasks: (ctx) => [{ label: 'torrentio', run: () => search(ctx.type, ctx.id) }],
};
