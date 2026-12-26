// Release-name parsing: resolution, quality (source), languages, episode match.
import { stripSubtitlePhrases } from './lang.js';

const RES_RULES = [
  ['8k', /\b(4320p|8k)\b/i],
  ['4k', /\b(2160p|4k|uhd)\b/i],
  ['1440p', /\b1440p\b/i],
  ['1080p', /\b1080[pi]\b/i],
  ['720p', /\b720p\b/i],
  ['480p', /\b(480p|sd)\b/i],
  ['360p', /\b360p\b/i],
];

// Order matters: most specific first.
const QUALITY_RULES = [
  ['BluRay REMUX', /\b(bd|blu-?ray|uhd)?[ .-]?remux\b/i],
  ['CAM', /\b(hd-?)?cam(-?rip)?\b/i],
  ['TeleSync', /\b(hd-?)?(ts|telesync|pdvd)\b/i],
  ['TeleCine', /\b(tc|telecine)\b/i],
  ['SCR', /\b(dvd-?)?scr(eener)?\b/i],
  ['R5', /\br5\b/i],
  ['PPVRip', /\bppv(-?rip)?\b/i],
  ['UHDRip', /\buhd-?rip\b/i],
  ['BDRip', /\bbd-?rip\b/i],
  ['BRRip', /\bbr-?rip\b/i],
  ['BluRay', /\b(blu-?ray|bdremux|bd)\b/i],
  ['WEB-DL', /\bweb-?dl\b|\b(amzn|nf|dsnp|hmax|atvp|pcok)\b.*\bweb\b|\bweb\b(?!\s*-?\s*rip)/i],
  ['WEBRip', /\bweb-?rip\b/i],
  ['HDRip', /\bhd-?rip\b/i],
  ['DVDRip', /\bdvd-?rip\b/i],
  ['DVD', /\bdvd(5|9|r)?\b/i],
  ['HDTV', /\bhdtv\b/i],
  ['SATRip', /\bsat-?rip\b/i],
  ['TVRip', /\btv-?rip\b/i],
];

export const LANGUAGES = {
  english: '🇬🇧', japanese: '🇯🇵', russian: '🇷🇺', italian: '🇮🇹', portuguese: '🇵🇹', spanish: '🇪🇸',
  castellano: '🇪🇸', latino: '🇲🇽', korean: '🇰🇷', chinese: '🇨🇳', taiwanese: '🇹🇼', french: '🇫🇷',
  german: '🇩🇪', dutch: '🇳🇱', hindi: '🇮🇳', urdu: '🇵🇰', telugu: '🇮🇳', tamil: '🇮🇳', malayalam: '🇮🇳',
  kannada: '🇮🇳', bengali: '🇧🇩', punjabi: '🇮🇳', marathi: '🇮🇳', polish: '🇵🇱',
  lithuanian: '🇱🇹', latvian: '🇱🇻', estonian: '🇪🇪', czech: '🇨🇿', slovakian: '🇸🇰', slovenian: '🇸🇮',
  hungarian: '🇭🇺', romanian: '🇷🇴', bulgarian: '🇧🇬', serbian: '🇷🇸', croatian: '🇭🇷', ukrainian: '🇺🇦',
  greek: '🇬🇷', danish: '🇩🇰', finnish: '🇫🇮', swedish: '🇸🇪', norwegian: '🇳🇴', turkish: '🇹🇷',
  arabic: '🇸🇦', persian: '🇮🇷', hebrew: '🇮🇱', vietnamese: '🇻🇳', indonesian: '🇮🇩', malay: '🇲🇾', thai: '🇹🇭',
};

const LANG_RULES = {
  english: /\b(eng(lish)?)\b/i,
  japanese: /\b(jap(anese)?|jpn)\b/i,
  russian: /\b(rus(sian)?)\b/i,
  italian: /\b(ita(lian)?)\b/i,
  portuguese: /\b(por(tuguese)?|pt-?br|dublado)\b/i,
  spanish: /\b(spa(nish)?|esp(anol)?)\b/i,
  castellano: /\bcastellano\b/i,
  latino: /\b(latino|lat)\b/i,
  korean: /\b(kor(ean)?)\b/i,
  chinese: /\b(chi(nese)?|chs|cht|mandarin|cantonese)\b/i,
  taiwanese: /\btaiwanese\b/i,
  french: /\b(fre(nch)?|fra|vff|truefrench)\b/i,
  german: /\b(ger(man)?|deu|deutsch)\b/i,
  dutch: /\b(dut(ch)?|nl)\b/i,
  hindi: /(?:^|[^\p{L}])(hin(di)?|हिंदी|हिन्दी)(?![\p{L}])/iu,
  urdu: /(?:^|[^\p{L}])(urdu|urd|اردو)(?![\p{L}])/iu,
  malayalam: /\b(mal(ayalam)?)\b/i,
  kannada: /\b(kan(nada)?)\b/i,
  bengali: /\b(bengali|bangla)\b/i,
  punjabi: /\b(pun(jabi)?|panjabi)\b/i,
  marathi: /\b(mar(athi)?)\b/i,
  telugu: /\b(tel(ugu)?)\b/i,
  tamil: /\b(tam(il)?)\b/i,
  polish: /\b(pol(ish)?|pl)\b/i,
  lithuanian: /\blit(huanian)?\b/i,
  latvian: /\blatvian\b/i,
  estonian: /\best(onian)?\b/i,
  czech: /\b(cze(ch)?|cz)\b/i,
  slovakian: /\b(slo(vak(ian)?)?|sk)\b/i,
  slovenian: /\bslovenian\b/i,
  hungarian: /\b(hun(garian)?)\b/i,
  romanian: /\b(rom(anian)?|ro)\b/i,
  bulgarian: /\bbul(garian)?\b/i,
  serbian: /\bserbian\b/i,
  croatian: /\b(cro(atian)?|hrv)\b/i,
  ukrainian: /\b(ukr(ainian)?)\b/i,
  greek: /\b(gre(ek)?)\b/i,
  danish: /\b(dan(ish)?)\b/i,
  finnish: /\b(fin(nish)?)\b/i,
  swedish: /\b(swe(dish)?)\b/i,
  norwegian: /\b(nor(wegian)?)\b/i,
  turkish: /\b(tur(kish)?)\b/i,
  arabic: /\b(ara(bic)?)\b/i,
  persian: /\b(per(sian)?|farsi)\b/i,
  hebrew: /\b(heb(rew)?)\b/i,
  vietnamese: /\b(vie(tnamese)?)\b/i,
  indonesian: /\bindonesian\b/i,
  malay: /\bmalay\b/i,
  thai: /\bthai\b/i,
};

const clean = (s) => String(s || '').replace(/[._]/g, ' ');

export function parseResolution(name) {
  const n = clean(name);
  for (const [res, re] of RES_RULES) if (re.test(n)) return res;
  return 'unknown';
}

export function parseQuality(name) {
  const n = clean(String(name || '').replace(/\.ts$/i, ''));
  for (const [q, re] of QUALITY_RULES) if (re.test(n)) return q;
  return null;
}

/** Audio languages named in a release ("<lang> subs" phrases don't count). */
export function parseLanguages(name) {
  const n = stripSubtitlePhrases(name);
  const langs = Object.keys(LANG_RULES).filter((l) => LANG_RULES[l].test(n));
  // Handle compact/spaced release tags like [En+Hi+], [Tam + Tel + Hin + Mal + Kan], (Hin-Eng)
  const bracketed = n.match(/[\[(]([a-z]{2,4}(?:\s*[+/|-]\s*[a-z]{2,4})+\+?)[\])]/gi) || [];
  const tokenMap = {
    en: 'english', eng: 'english', hi: 'hindi', hin: 'hindi', ur: 'urdu', urd: 'urdu',
    te: 'telugu', tel: 'telugu', ta: 'tamil', tam: 'tamil', ml: 'malayalam', mal: 'malayalam',
    kn: 'kannada', kan: 'kannada', bn: 'bengali', ben: 'bengali', pa: 'punjabi', pun: 'punjabi',
    mr: 'marathi', mar: 'marathi', de: 'german', ger: 'german', deu: 'german',
    fr: 'french', fre: 'french', fra: 'french', es: 'spanish', spa: 'spanish', esp: 'spanish',
    it: 'italian', ita: 'italian', pt: 'portuguese', por: 'portuguese', ru: 'russian', rus: 'russian',
    ja: 'japanese', jpn: 'japanese', ko: 'korean', kor: 'korean', zh: 'chinese', chi: 'chinese',
    ar: 'arabic', ara: 'arabic', tr: 'turkish', tur: 'turkish',
  };
  for (const grp of bracketed) {
    for (const code of grp.replace(/[\[\]()]/g, '').toLowerCase().split(/\s*[+/|-]\s*/).filter(Boolean)) {
      const lang = tokenMap[code];
      if (lang && !langs.includes(lang)) langs.push(lang);
    }
  }
  // A track count alone gives no evidence of any particular language.
  return langs;
}

export function parseAudioLabel(name) {
  const n = clean(name);
  if (/\bmulti(?:[ -]?audio)?\b/i.test(n)) return 'Multi Audio';
  if (/\bdual[ -]?audio\b/i.test(n)) return 'Dual Audio';
  return null;
}

export function cleanDisplayTitle(name) {
  let s = String(name || '');
  if (s.includes('┈➤')) {
    const after = s.split('┈➤').pop().trim();
    if (after) s = after;
  }
  return s.replace(/^www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+\s+-\s+(?=\S)/i, '').trim();
}

export function parseTags(name) {
  const n = clean(name);
  const tags = [];
  if (/\b(hdr10\+|hdr10[ -]?plus)(?![a-z0-9])/i.test(n)) tags.push('HDR10+');
  else if (/\bhdr(10)?\b/i.test(n)) tags.push('HDR');
  if (/\b(dv|dovi|dolby[ .-]?vision)\b/i.test(n)) tags.push('DV');
  if (/\b(x265|h ?265|hevc)\b/i.test(n)) tags.push('HEVC');
  else if (/\b(x264|h ?264|avc)\b/i.test(n)) tags.push('AVC');
  if (/\batmos\b/i.test(n)) tags.push('Atmos');
  return tags;
}

/** Video codec. */
export function parseEncode(name) {
  const n = clean(name);
  if (/\bav1\b/i.test(n)) return 'AV1';
  if (/\b(x265|h ?265|hevc)\b/i.test(n)) return 'HEVC';
  if (/\b(x264|h ?264|avc)\b/i.test(n)) return 'AVC';
  if (/\bvc-?1\b/i.test(n)) return 'VC-1';
  if (/\bxvid\b/i.test(n)) return 'XviD';
  if (/\bdivx\b/i.test(n)) return 'DivX';
  return null;
}

// Most specific first; a release can carry several (e.g. TrueHD Atmos).
const AUDIO_RULES = [
  ['Atmos', /\batmos\b/i],
  ['TrueHD', /\btrue-?hd\b/i],
  ['DTS:X', /\bdts[ :-]?x\b/i],
  ['DTS-HD MA', /\bdts[ -]?hd[ -]?ma\b/i],
  ['DTS-HD', /\bdts[ -]?hd\b(?![ -]?ma)/i],
  ['DTS', /\bdts\b(?![ :-]?(?:hd|x)\b)/i],
  ['DD+', /\b(ddp|dd\+|e-?ac-?3|eac3)(?:[ ]?\d[ .]\d)?\b|\bdd\+/i],
  ['DD', /\b(dd|ac-?3|dolby[ ]?digital)(?:[ ]?\d[ .]\d)?\b(?!\+)/i],
  ['AAC', /\baac(?:[ ]?\d[ .]\d)?\b/i],
  ['FLAC', /\bflac\b/i],
  ['OPUS', /\bopus\b/i],
];

export function parseAudio(name) {
  const n = clean(name);
  const out = AUDIO_RULES.filter(([, re]) => re.test(n)).map(([a]) => a);
  if (out.includes('DD+')) return out.filter((a) => a !== 'DD');
  return out;
}

export function parseChannels(name) {
  const n = String(name || '').replace(/_/g, ' ');
  const m = n.match(/(?:^|[^\d])([2578])[ .]([01])(?:ch)?(?![\d])/i);
  if (m) return `${m[1]}.${m[2]}`;
  if (/\b(stereo)\b/i.test(n)) return '2.0';
  return null;
}

/** Scene/P2P group: the tag after the last dash, e.g. "...x265-GROUP.mkv" -> GROUP. */
export function parseReleaseGroup(name) {
  const base = String(name || '').replace(/\.(mkv|mp4|avi|mov|wmv|m4v|ts|m2ts|webm)$/i, '').replace(/\[[^\]]*\]$/, '').trim();
  const m = base.match(/-([A-Za-z0-9][A-Za-z0-9_]{1,24})$/);
  if (!m) return null;
  const g = m[1];
  if (/^(\d{3,4}p|x26[45]|h26[45]|hevc|web|dl|rip|hdr|dts|aac|\d+)$/i.test(g)) return null;
  return g;
}

/** Four-digit years (1920-2039) mentioned in a release name. */
export function parseYears(name) {
  return [...clean(name).matchAll(/(?:^|[^\d])((?:19[2-9]|20[0-3])\d)(?!\d)/g)].map((m) => Number(m[1]));
}

/** True when a release/file name refers to the given season+episode (or a season pack). */
export function matchesEpisode(name, season, episode, { allowPack = true } = {}) {
  const n = clean(name);
  const s = Number(season);
  const e = Number(episode);
  const explicitList = n.match(/\bS(\d{1,2})E(\d{1,3})((?:E\d{1,3})+)(?:v\d+)?\b/i);
  if (explicitList) return Number(explicitList[1]) === s &&
    [Number(explicitList[2]), ...[...explicitList[3].matchAll(/E(\d{1,3})/gi)].map(m => Number(m[1]))].includes(e);
  // A plain number following E01 may describe bit depth or channels. Only
  // an explicit range delimiter denotes more episodes, never a space alone.
  const se =
    n.match(/\bS(\d{1,2})\s*[-–]?\s*EP?\s*\(?(\d{1,3})(?:v\d+)?\b(?:\s*[-–]\s*(?:EP?\s*)?(?![257]\s+[01]\b)(\d{1,3})(?:v\d+)?\b(?!\s*(?:bit|ch(?:annels?)?|fps|mb|gb)\b))?/i) ||
    n.match(/\b(\d{1,2})x(\d{1,3})(?:v\d+)?\b/i) ||
    n.match(/\bS(\d{1,2})\s+[-–]\s+0*(\d{1,3})(?:v\d+)?\b(?!\s*(?:bit|ch(?:annels?)?|fps|mb|gb|p)\b)/i);
  if (se) {
    const ss = Number(se[1]);
    const e1 = Number(se[2]);
    const e2 = se[3] ? Number(se[3]) : e1;
    return ss === s && e >= e1 && e <= e2;
  }
  if (!allowPack) return false;
  if (s === 1 && !/\b(?:S0?[2-9]|S[1-9]\d|Season[ .-]*0?[2-9]|Season[ .-]*[1-9]\d|Staffel[ .-]*0?[2-9]|Staffel[ .-]*[1-9]\d|\d{1,2}x\d|(?:\d+(?:nd|rd|th))\s+Season)\b/i.test(n)) {
    const epOnly = n.match(/\b(?:e|ep|episode|epi|folge)[ .-]?0*(\d{1,3})(?:v\d+)?\b/i);
    if (epOnly) return Number(epOnly[1]) === e;
    const hyph = String(name || '').match(/(?:^|\s)[-–]\s*0*(\d{1,3})(?:v\d+)?(?=\s*(?:$|[\[(]|\.(?:mkv|mp4|avi|webm)|\b(?:2160p|1080p|720p|480p|4k|uhd|web|bd|bluray|hdr|av1|hevc|x26[45]|h26[45]|dual|multi|aac|flac|opus)\b))/i);
    if (hyph) return Number(hyph[1]) === e;
  }
  const range = n.match(/\b(?:S|Staffel[ -]?)(\d{1,2})[ -]?-[ -]?(?:S|Staffel[ -]?)?(\d{1,2})\b/i);
  if (range) return s >= Number(range[1]) && s <= Number(range[2]);
  const pack = n.match(/\bS(?:eason|taffel)?[ -]?(\d{1,2})\b(?![ -]?E\d)/i);
  if (pack) return Number(pack[1]) === s;
  return /\b(?:all seasons|complete series|alle staffeln|komplette serie)\b/i.test(n);
}

/** True when a release title represents a multi-episode, season, or complete-series pack. */
export function isSeasonPackTitle(name) {
  const n = clean(name);
  if (!n) return false;
  if (/\bS\d{1,2}E\d{1,3}(?:E\d{1,3})+(?:v\d+)?\b/i.test(n)) return true;
  const er =
    n.match(/\bS\d{1,2}\s*[-–]?\s*EP?\s*\(?(\d{1,3})(?:v\d+)?\s*[-–]\s*(?:EP?\s*)?(?![257]\s+[01]\b)(\d{1,3})(?:v\d+)?\b(?!\s*(?:bit|ch(?:annels?)?|fps|mb|gb)\b)/i) ||
    n.match(/\b\d{1,2}x(\d{1,3})\s*[-–]\s*(\d{1,3})\b/i) ||
    n.match(/\b(?:e|ep|episode)\s*0*(\d{1,3})\s*[-–]\s*(?:e|ep)?\s*0*(\d{1,3})\b/i);
  if (er && Number(er[2]) > Number(er[1])) return true;
  if (/\b(?:S|Staffel[ -]?)\d{1,2}(?:[ -]?-[ -]?(?:S|Staffel[ -]?)\d{1,2}|-\d{1,2})\b/i.test(n)) return true;
  if (/\b(?:batch|all seasons|complete series|alle staffeln|komplette serie)\b/i.test(n)) return true;
  if (/\bseason\s+\d{1,2}\s*[-–]\s*\d{1,2}\b/i.test(n)) return true;
  if (/\bcomplete\s+s\d{1,2}\b/i.test(n)) return true;
  const hasSingleEp =
    /\bS\d{1,2}\s*[-–]?\s*EP?\s*\(?\d{1,3}\b/i.test(n) ||
    /\bS\d{1,2}\s+[-–]\s+0*\d{1,3}(?:v\d+)?\b(?!\s*(?:bit|ch(?:annels?)?|fps|mb|gb|p)\b)/i.test(n) ||
    /\b\d{1,2}x\d{1,3}\b/i.test(n) ||
    /\b(?:e|ep|episode|epi|folge)[ -]?0*\d{1,3}\b/i.test(n);
  return !hasSingleEp && /\bS(?:eason|taffel)?[ -]?\d{1,2}\b/i.test(n);
}

const VIDEO_EXT = /\.(mkv|mp4|avi|mov|wmv|m4v|ts|m2ts|webm|flv)$/i;
export const isVideo = (name) => VIDEO_EXT.test(String(name || '')) && !/\bsample\b/i.test(name);

/**
 * Pick the best file from a torrent file list for the requested content.
 * strict: for an episode, never fall back to "largest video" when several videos
 * exist and none is the episode (that is how wrong episodes get played).
 */
/** Episode number from names like "E05", "Ep.05", "Episode 5", "Folge 05" that carry no season (else null). */
function episodeOnly(name) {
  const base = clean(String(name).split('/').pop());
  if (/\bS\d{1,2}\s*[-–]?\s*E/i.test(base) || /\b\d{1,2}x\d{1,3}\b/i.test(base)) return null;
  const m = base.match(/\b(?:e|ep|episode|epi|folge)[ -]?0*(\d{1,3})\b/i);
  return m ? Number(m[1]) : null;
}

export function pickFile(files, { season, episode, strict = false, matchContent } = {}) {
  const videos = files.filter((f) => isVideo(f.name || f.path) && (!matchContent || matchContent(f)));
  if (!videos.length) return null;
  let candidates = videos;
  if (season != null && episode != null) {
    let matched = videos.filter((f) => matchesEpisode(String(f.path || f.name).split(/[\\/]/).pop(), season, episode, { allowPack: false }));
    // Packs often name files "E05", "Ep 05", "Episode 5", "Folge 05" without the season.
    if (!matched.length) matched = videos.filter((f) => {
      const path = String(f.path || f.name).replace(/\\/g, '/');
      if (episodeOnly(path) !== Number(episode)) return false;
      const folder = path.split('/').slice(0, -1).reverse()
        .map((part) => clean(part).match(/\bS(?:eason|taffel)?[ -]?(\d{1,2})\b/i)).find(Boolean);
      return folder ? Number(folder[1]) === Number(season) : !matchContent;
    });
    if (matched.length) candidates = matched;
    else if (strict) return null;
  }
  return [...candidates].sort((a, b) => (b.size || 0) - (a.size || 0))[0] || null;
}

export function formatSize(bytes) {
  if (!bytes) return '?';
  const gb = bytes / 1024 ** 3;
  return gb >= 1 ? `${gb.toFixed(2)} GB` : `${(bytes / 1024 ** 2).toFixed(2)} MB`;
}

export function is3D(name) {
  return /\b(3d|hsbs|sbs|hou|half-?sbs|half-?ou|mvc)\b/i.test(clean(name));
}

export function calcBitrateMbps(bytes, runtimeMin) {
  if (!bytes || !runtimeMin || runtimeMin <= 0) return 0;
  return (bytes * 8) / (runtimeMin * 60 * 1_000_000);
}
