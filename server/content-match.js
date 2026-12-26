// Validate the requested identity independently of an indexer's claimed IMDb match.
import { cleanDisplayTitle, parseYears } from './parse.js';

const normalize = (s) => String(s || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/(?<=\p{L})['’ʼ](?=\p{L})/gu, '')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const releaseMarker = /^(?:19\d{2}|20\d{2}|s\d{1,2}(?:e\d{1,3})*|season|staffel|folge|\d{1,2}x\d{1,3}|e\d{1,3}|ep|episode|(?:4320|2160|1440|1080|720|480|360)[pi]|[48]k|uhd|hd|sd|web|webrip|webdl|blu|bluray|bdrip|brrip|dvdrip|hdtv|remux|x26[45]|h26[45]|hevc|av1|hdr|proper|repack|extended|unrated|directors|multi|dual|eng|english|french|francais|fra|ger|german|deu|deutsch|hin|hindi|urd|urdu|tamil|telugu|complete|all|mkv|mp4|avi|ts|mov)$/i;

function titles(meta) {
  const part = String(meta?.name || '').match(/^([^:–—-]+)[:–—-]\s*(.*?)\s*[-–—]?\s*part\s*(\d+)$/i);
  return [meta?.name, meta?.originalTitle, ...(part ? [part[1]+' '+part[3],part[1]+' '+part[3]+' '+part[2]] : []), ...(Array.isArray(meta?.aliases) ? meta.aliases.filter(x => typeof x === 'string') : [])]
    .map(normalize).filter(Boolean).sort((a,b) => b.length-a.length);
}

export function matchesTitle(filename, meta, type) {
  const names = titles(meta);
  if (!names.length) return true;
  if (typeof filename !== 'string' || !filename.trim()) return false;
  const raw = cleanDisplayTitle(filename.split(/[\\/]/).pop()).replace(/^\s*(?:\[[^\]]+\]\s*)+/, '');
  const release = normalize(raw);
  return names.some(name => {
    if (release !== name && !release.startsWith(name + ' ')) return false;
    let suffix = release.slice(name.length).trim();
    // Some catalogues put genre labels before the year inside parentheses.
    // Accept only known genre tokens and the exact year, never an arbitrary subtitle.
    if (type === 'movie' && /\([^()]*\b(?:19|20)\d{2}\s*\)/.test(raw)) {
      const genre = suffix.match(/^(?:(?:crime|drama|comedy|adventure|romance|mystery|action|horror|thriller|silent|film noir|fantasy|western|documentary|animation) ){1,4}((?:19|20)\d{2})\b/);
      if (genre && genre[1] === String(meta.year || meta.releaseInfo || '').slice(0,4)) suffix = suffix.slice(genre[0].length - 4);
    }
    if (suffix && !releaseMarker.test(suffix.split(' ')[0])) return false;
    if (type === 'movie') {
      if (/\b(?:s\d{1,2}e\d{1,3}|\d{1,2}x\d{1,3}|season\s+\d+)\b/i.test(suffix)) return false;
      const year = Number(String(meta?.year || meta?.releaseInfo || '').slice(0,4));
      const years = parseYears(suffix);
      // Release-year differences of one year can be legitimate festival/region dates.
      if (year && years.length && !years.some(y => Math.abs(y-year) <= 1)) return false;
    }
    return true;
  });
}

export function validContentId(type,id) {
  return type === 'movie' ? /^tt\d+$/.test(id) :
    type === 'series' && /^tt\d+:\d{1,3}:[1-9]\d{0,3}$/.test(id);
}

const RELEASE_GRACE_MS = 24 * 3600_000;

export function episodeAvailable(meta, id, now = Date.now()) {
  const [imdb, season, episode] = id.split(':');
  if (season == null) return true;
  const videos = (Array.isArray(meta?.videos) ? meta.videos : []).filter(v =>
    v && (v.season != null && v.episode != null && Number.isInteger(Number(v.season)) && Number.isInteger(Number(v.episode)) ||
      typeof v.id === 'string' && /^tt\d+:\d+:\d+$/.test(v.id)));
  // Missing metadata is not evidence that an episode does not exist.
  if (!videos.length) return true;
  const video = videos.find(v => v.id === id || (Number(v.season) === Number(season) && Number(v.episode) === Number(episode) &&
    (!v.id || !/^tt\d+:/.test(v.id) || v.id.startsWith(imdb + ':'))));
  if (!video) return false;
  const released = Date.parse(video.released || '');
  return !Number.isFinite(released) || released <= now + RELEASE_GRACE_MS;
}

export function fileMatchesContent(file, meta, type) {
  if (!titles(meta).length) return true;
  const full = String(file.path || file.name || '').replace(/\\/g,'/');
  if (matchesTitle(full, meta, type)) return true;
  // Episode-only filenames are acceptable inside an independently identified show folder.
  if (type !== 'series' || !/^(?:e|ep|episode|epi|s\d{1,2}e)[ ._-]*\d{1,3}(?:[ ._-]|$)/i.test(full.split('/').pop())) return false;
  return full.split('/').slice(0,-1).some(part => matchesTitle(part, meta, type));
}
