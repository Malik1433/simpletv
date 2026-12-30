// Stage: attach parsed metadata (resolution, quality, languages, tags, cache state)
// and, for cached torrents with a file list, the file that will actually play.
import {
  parseResolution, parseQuality, parseLanguages, parseAudioLabel, parseTags, parseEncode, parseAudio, parseChannels, parseReleaseGroup,
  pickFile, cleanDisplayTitle, is3D, calcBitrateMbps, isSeasonPackTitle,
} from '../parse.js';
import { detectHindi, detectUrdu, detectGerman, parseSubtitleLanguages } from '../lang.js';

export function enrich(torrents, { cachedMap = new Map(), season, episode, filesMap = null, originCountry = '', runtimeMin = 0, matchContent } = {}) {
  const out = [];
  for (let t of torrents) {
    let tracks;
    let selectedName;
    let displayTitle = t.title;
    let size = t.size;
    let isPack = false;
    let pickedSizeKnown = false;
    if (filesMap && filesMap.has(t.infoHash)) {
      const files = filesMap.get(t.infoHash);
      // strict: a season pack without this episode is dropped instead of playing the wrong file.
      const picked = pickFile(files, { season, episode, strict: true, matchContent: t.byImdb ? undefined : matchContent });
      if (!picked) continue; // fake/non-video torrent, or the episode is not inside
      tracks = picked.tracks;
      selectedName = String(picked.path || picked.name || '').split(/[\\/]/).pop();
      t = { ...t, fileId: picked.id };
      isPack = files.length > 1;
      if (isPack || !displayTitle) displayTitle = picked.name || displayTitle;
      if (picked.size) {
        size = picked.size;
        pickedSizeKnown = true;
      }
    } else {
      isPack = Boolean(season && episode && (isSeasonPackTitle(t.title) || (t.releaseTitle && isSeasonPackTitle(t.releaseTitle))));
    }
    const metaText = [t.releaseTitle, isPack ? `${t.title} ${displayTitle}` : t.title].filter(Boolean).join(' ');
    // A single video may specify audio that the release title omits.
    const languageText = [metaText, selectedName !== displayTitle && selectedName,
      ...(t.audioLabels || [])].filter(Boolean).join('\n');
    const resolution = parseResolution(metaText);
    const estRuntime = runtimeMin > 0 ? runtimeMin : (season ? 45 : 120);
    const languages = tracks ? tracks.audio : parseLanguages(languageText);
    const subtitles = tracks ? tracks.subtitles : parseSubtitleLanguages(metaText);
    const audioLabel = tracks ? null : parseAudioLabel(languageText);
    let audioState = 'none';
    if (tracks) {
      if (tracks.audio.length > 0 && !(tracks.unknown > 0)) audioState = 'verified_container';
      else if (tracks.audio.length > 0 && tracks.unknown > 0) audioState = 'partial_container';
      else audioState = 'unknown_container';
    } else if (languages.length > 0 || audioLabel) {
      audioState = 'filename_inferred';
    } else if (subtitles.length > 0) {
      audioState = 'subtitle_only';
    }
    const audioVerified = audioState === 'verified_container';
    const audioSource = tracks
      ? 'container'
      : audioState === 'filename_inferred'
        ? 'filename'
        : audioState === 'subtitle_only'
          ? 'subtitle_only'
          : 'none';
    out.push({
      ...t,
      displayTitle: cleanDisplayTitle(displayTitle),
      size,
      isPack,
      is3d: is3D(metaText),
      bitrateMbps: isPack && !pickedSizeKnown ? 0 : calcBitrateMbps(size, estRuntime),
      resolution: resolution === 'unknown' && t.listedResolution ? t.listedResolution : resolution,
      quality: parseQuality(metaText),
      tracks,
      audioState,
      audioVerified,
      audioSource,
      languages,
      subtitles,
      audioLabel,
      hindi: detectHindi(tracks ? tracks.audio.join(' ') : languageText, { originCountry }),
      urdu: detectUrdu(tracks ? tracks.audio.join(' ') : languageText, { originCountry }),
      german: detectGerman(tracks ? tracks.audio.join(' ') : languageText, { originCountry }),
      tags: parseTags(metaText),
      encode: parseEncode(metaText),
      audio: parseAudio(metaText),
      channels: parseChannels(metaText),
      releaseGroup: parseReleaseGroup(displayTitle) || parseReleaseGroup(t.title),
      cached: cachedMap.has(t.infoHash) ? cachedMap.get(t.infoHash) : null,
    });
  }
  return out;
}
