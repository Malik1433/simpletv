// Stage: attach parsed metadata (resolution, quality, languages, tags, cache state)
// and, for cached torrents with a file list, the file that will actually play.
import { parseResolution, parseQuality, parseLanguages, parseAudioLabel, parseTags, pickFile, cleanDisplayTitle } from '../parse.js';

export function enrich(torrents, { cachedMap = new Map(), season, episode, filesMap = null } = {}) {
  const out = [];
  for (const t of torrents) {
    let displayTitle = t.title;
    let size = t.size;
    let isPack = false;
    if (filesMap && filesMap.has(t.infoHash)) {
      const files = filesMap.get(t.infoHash);
      const picked = pickFile(files, { season, episode });
      if (!picked) continue; // drop fake/non-video cached torrents (e.g. .exe)
      isPack = files.length > 1;
      if (isPack || !displayTitle) displayTitle = picked.name || displayTitle;
      if (picked.size) size = picked.size;
    }
    const metaText = isPack ? `${t.title} ${displayTitle}` : t.title;
    out.push({
      ...t,
      displayTitle: cleanDisplayTitle(displayTitle),
      size,
      isPack,
      resolution: parseResolution(metaText),
      quality: parseQuality(metaText),
      languages: parseLanguages(metaText),
      audioLabel: parseAudioLabel(metaText),
      tags: parseTags(metaText),
      cached: cachedMap.has(t.infoHash) ? cachedMap.get(t.infoHash) : null,
    });
  }
  return out;
}
