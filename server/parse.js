// Release-name parsing: resolution, quality (source), languages, episode match.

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
  german: '🇩🇪', dutch: '🇳🇱', hindi: '🇮🇳', telugu: '🇮🇳', tamil: '🇮🇳', polish: '🇵🇱',
  lithuanian: '🇱🇹', latvian: '🇱🇻', estonian: '🇪🇪', czech: '🇨🇿', slovakian: '🇸🇰', slovenian: '🇸🇮',
  hungarian: '🇭🇺', romanian: '🇷🇴', bulgarian: '🇧🇬', serbian: '🇷🇸', croatian: '🇭🇷', ukrainian: '🇺🇦',
  greek: '🇬🇷', danish: '🇩🇰', finnish: '🇫🇮', swedish: '🇸🇪', norwegian: '🇳🇴', turkish: '🇹🇷',
  arabic: '🇸🇦', persian: '🇮🇷', hebrew: '🇮🇱', vietnamese: '🇻🇳', indonesian: '🇮🇩', malay: '🇲🇾', thai: '🇹🇭',
};

const LANG_RULES = {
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
  french: /\b(fre(nch)?|fra|vff|vostfr|truefrench)\b/i,
  german: /\b(ger(man)?|deu)\b/i,
  dutch: /\b(dut(ch)?|nl)\b/i,
  hindi: /\b(hin(di)?)\b/i,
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
  const n = clean(name);
  for (const [q, re] of QUALITY_RULES) if (re.test(n)) return q;
  return null;
}

export function parseLanguages(name) {
  const n = clean(name);
  const langs = Object.keys(LANG_RULES).filter((l) => LANG_RULES[l].test(n));
  // Handle compact release tags like [En+Hi+], [En+Ta+Te], (Hi+Te)
  const bracketed = n.match(/[\[(]([a-z]{2}(?:\+[a-z]{2})*\+?)[\])]/gi) || [];
  const tokenMap = { en: 'english', hi: 'hindi', te: 'telugu', ta: 'tamil', de: 'german', fr: 'french', es: 'spanish', it: 'italian', pt: 'portuguese', ru: 'russian', ja: 'japanese', ko: 'korean' };
  for (const grp of bracketed) {
    for (const code of grp.replace(/[\[\]()+]/g, '+').toLowerCase().split('+').filter(Boolean)) {
      const lang = tokenMap[code];
      if (lang && !langs.includes(lang)) langs.push(lang);
    }
  }
  if (/\b(multi|dual[ -]?audio)\b/i.test(n) && !langs.includes('english')) langs.unshift('english');
  return langs;
}

export function parseAudioLabel(name) {
  const n = clean(name);
  if (/\bmulti(?:[ -]?audio)?\b/i.test(n)) return 'Multi Audio';
  if (/\bdual[ -]?audio\b/i.test(n)) return 'Dual Audio';
  return null;
}

export function cleanDisplayTitle(name) {
  return String(name || '').replace(/^www\.[^\s/-]+\s*-\s*/i, '').trim();
}

export function parseTags(name) {
  const n = clean(name);
  const tags = [];
  if (/\b(hdr10\+|hdr10plus)(?![a-z0-9])/i.test(n)) tags.push('HDR10+');
  else if (/\bhdr(10)?\b/i.test(n)) tags.push('HDR');
  if (/\b(dv|dovi|dolby[ .]?vision)\b/i.test(n)) tags.push('DV');
  if (/\b(x265|h ?265|hevc)\b/i.test(n)) tags.push('HEVC');
  else if (/\b(x264|h ?264|avc)\b/i.test(n)) tags.push('AVC');
  if (/\batmos\b/i.test(n)) tags.push('Atmos');
  return tags;
}

/** True when a release/file name refers to the given season+episode (or a season pack). */
export function matchesEpisode(name, season, episode, { allowPack = true } = {}) {
  const n = clean(name);
  const s = Number(season);
  const e = Number(episode);
  const se =
    n.match(/\bS(\d{1,2})\s*[-–]?\s*E(\d{1,3})(?:\s*[-–]?\s*E?(\d{1,3}))?\b/i) ||
    n.match(/\bS(\d{1,2})\s*[-–]?\s*EP?\s*(\d{1,3})(?:\s*[-–]\s*(?:EP?\s*)?(\d{1,3}))?\b/i) ||
    n.match(/\b(\d{1,2})x(\d{1,3})\b/i);
  if (se) {
    const ss = Number(se[1]);
    const e1 = Number(se[2]);
    const e2 = se[3] ? Number(se[3]) : e1;
    return ss === s && e >= e1 && e <= e2;
  }
  if (!allowPack) return false;
  const pack = n.match(/\bS(?:eason)?[ -]?(\d{1,2})\b(?![ -]?E\d)/i);
  if (pack) return Number(pack[1]) === s;
  const range = n.match(/\bS(\d{1,2})[ -]?-[ -]?S?(\d{1,2})\b/i);
  if (range) return s >= Number(range[1]) && s <= Number(range[2]);
  return /\b(complete|all seasons)\b/i.test(n);
}

const VIDEO_EXT = /\.(mkv|mp4|avi|mov|wmv|m4v|ts|m2ts|webm|flv)$/i;
export const isVideo = (name) => VIDEO_EXT.test(String(name || '')) && !/\bsample\b/i.test(name);

/** Pick the best file from a torrent file list for the requested content. */
export function pickFile(files, { season, episode } = {}) {
  const videos = files.filter((f) => isVideo(f.name || f.path));
  if (!videos.length) return null;
  let candidates = videos;
  if (season != null && episode != null) {
    const matched = videos.filter((f) => matchesEpisode(f.path || f.name, season, episode, { allowPack: false }));
    if (matched.length) candidates = matched;
  }
  return [...candidates].sort((a, b) => (b.size || 0) - (a.size || 0))[0] || null;
}

export function formatSize(bytes) {
  if (!bytes) return '?';
  const gb = bytes / 1024 ** 3;
  return gb >= 1 ? `${gb.toFixed(2)} GB` : `${(bytes / 1024 ** 2).toFixed(2)} MB`;
}
