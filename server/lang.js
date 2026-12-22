// Language detection with Hindi/Urdu as first-class citizens.
//
// Release names are noisy: "MULTi" usually means French+English, "ESub" means
// English subtitles (not audio), "Hindi Subs" is not Hindi audio, and a Hindi
// track can be the original, an official dub, a fan/"line" (cam-recorded) dub,
// or one track of a dual-audio release. detectHindi() says which, with a
// confidence, so ranking can prefer real Hindi audio.

const clean = (s) => String(s || '').replace(/[._]/g, ' ');

const HINDI = String.raw`(?:hindi|hin|हिंदी|हिन्दी)`;
const GERMAN = String.raw`(?:ger(?:man)?|deu|deutsch)`;
const URDU = String.raw`(?:urdu|urd|اردو)`;
const WORDS = {
  german: GERMAN, english: 'eng(?:lish)?', hindi: HINDI, urdu: URDU,
  arabic: 'ara(?:bic)?', spanish: 'spa(?:nish)?|esp(?:anol)?', french: 'fre(?:nch)?|fra',
  japanese: 'jap(?:anese)?|jpn', korean: 'kor(?:ean)?', tamil: 'tam(?:il)?',
  telugu: 'tel(?:ugu)?', italian: 'ita(?:lian)?', portuguese: 'por(?:tuguese)?',
  turkish: 'tur(?:kish)?', russian: 'rus(?:sian)?', chinese: 'chi(?:nese)?|chs|cht',
  punjabi: 'punjabi', malayalam: 'malayalam', bengali: 'bengali|bangla', kannada: 'kannada',
};
const SUB = String.raw`(?:sub(?:s|titles?|bed)?|srt|untertitel)`;
const word = Object.values(WORDS).join('|');
const phrases = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:(?:${word})[ -]?(?:soft|hard|hc)?[ -]?${SUB}(?!\s*:)|${SUB}[ :_-]+(?:${word})|e-?subs?|vostfr|ger-?sub(?:s)?)(?![\p{L}\p{N}])`, 'giu');
const rules = Object.entries(WORDS).map(([lang, w]) => [lang, new RegExp(String.raw`(?<!\p{L})(?:${w})(?!\p{L})`, 'iu')]);

export function parseSubtitleLanguages(name) {
  const out = new Set();
  for (const phrase of clean(name).match(phrases) || []) {
    if (/^e-?subs?$/i.test(phrase)) out.add('english');
    else if (/^vostfr$/i.test(phrase)) out.add('french');
    else {
      const language = phrase.replace(/(?:soft|hard|hc)?(?:sub(?:s|titles?|bed)?|srt|untertitel)$/i, '');
      for (const [lang, re] of rules) if (re.test(language)) out.add(lang);
    }
  }
  return [...out];
}

export function stripSubtitlePhrases(name) {
  return clean(name).replace(phrases, ' ');
}

const hasHindi = (n) => new RegExp(String.raw`(?:^|[^\p{L}])${HINDI}(?![\p{L}])`, 'iu').test(n) || /[[(+ ]hi(?:\+|[\])])/i.test(n);
const hasUrdu = (n) => new RegExp(String.raw`(?:^|[^\p{L}])${URDU}(?![\p{L}])`, 'iu').test(n) || /[[(+ ]ur(?:\+|[\])])/i.test(n);

/**
 * Classify the Hindi audio in a release.
 * kind: 'original' | 'dual' | 'dubbed' | 'line' | 'subs' | 'none' | 'unknown'
 *   original: Hindi is the film's own language (ORG tag, or an Indian title with no dub marker)
 *   dual:     Hindi is one of several audio tracks (Dual/Multi audio, Hin-Eng)
 *   dubbed:   Hindi dub (official or HQ)
 *   line:     cam/line-recorded Hindi audio (poor)
 *   subs:     only Hindi subtitles
 *   unknown:  Hindi mentioned, nothing else known
 * confidence: 'high' | 'medium' | 'low'
 */
export function detectHindi(name, { originCountry = '' } = {}) {
  const raw = clean(name);
  const audioText = stripSubtitlePhrases(name);
  const audio = hasHindi(audioText);
  if (!audio) {
    if (parseSubtitleLanguages(name).includes('hindi')) return { kind: 'subs', confidence: 'high' };
    return { kind: 'none', confidence: 'high' };
  }
  const indian = /\bindia\b/i.test(originCountry);
  if (/\b(line|cam|hq[ -]?cam|clean)[ -]?(audio|aud)\b|\bhindi[ -]?(line|cam)\b/i.test(raw)) return { kind: 'line', confidence: 'high' };
  if (/\b(org|original)(?:[ -]?(?:audio|aud|dd ?\d(?: \d)?|\d \d))?\b/i.test(raw)) return { kind: indian ? 'original' : 'dual', confidence: 'high' };
  const otherAudio = /\b(eng(?:lish)?|tam(?:il)?|tel(?:ugu)?|jap(?:anese)?|kor(?:ean)?)\b/i.test(audioText) || /[[(+ ](?:en|ta|te|ja|ko)(?:\+|[\])])/i.test(audioText);
  const dualTag = /\b(dual|multi|tri)[ -]?(audio|aud)?\b/i.test(raw);
  if (/\b(fan[ -]?dub|un ?official)\b/i.test(raw)) return { kind: 'dubbed', confidence: 'low' };
  if (/\b(dub(?:bed)?|hq[ -]?dub)\b/i.test(raw)) return { kind: dualTag || otherAudio ? 'dual' : 'dubbed', confidence: 'high' };
  if (dualTag || otherAudio) return { kind: 'dual', confidence: 'medium' };
  if (indian) return { kind: 'original', confidence: 'medium' };
  return { kind: 'unknown', confidence: 'low' };
}

/** Same idea for Urdu (most Urdu releases are Pakistani dramas/films or dubs). */
export function detectUrdu(name, { originCountry = '' } = {}) {
  const audioText = stripSubtitlePhrases(name);
  if (!hasUrdu(audioText)) {
    return parseSubtitleLanguages(name).includes('urdu') ? { kind: 'subs', confidence: 'high' } : { kind: 'none', confidence: 'high' };
  }
  const raw = clean(name);
  if (/\b(dub(?:bed)?)\b/i.test(raw)) return { kind: 'dubbed', confidence: 'high' };
  if (/\b(dual|multi)[ -]?(audio)?\b/i.test(raw)) return { kind: 'dual', confidence: 'medium' };
  if (/\bpakistan\b/i.test(originCountry)) return { kind: 'original', confidence: 'medium' };
  return { kind: 'unknown', confidence: 'low' };
}

/** Classify German audio: DL/Multi -> dual, LD/MD -> line, Dubbed -> dubbed, German origin -> original. */
export function detectGerman(name, { originCountry = '' } = {}) {
  const audioText = stripSubtitlePhrases(name);
  if (!/\b(ger(?:man)?|deu|deutsch)\b/i.test(audioText)) {
    return parseSubtitleLanguages(name).includes('german') ? { kind: 'subs', confidence: 'high' } : { kind: 'none', confidence: 'high' };
  }
  const raw = clean(name);
  if (/\b(ld|md|line[ -]?dub(?:bed)?|mic[ -]?dub(?:bed)?)\b/i.test(raw)) return { kind: 'line', confidence: 'high' };
  const withoutWebDl = raw.replace(/\bweb[ -]?dl\b/gi, ' ');
  if (/\b(dl|dual[ -]?audio|dual[ -]?lang(?:uage)?|ml|multi)\b/i.test(withoutWebDl)) return { kind: 'dual', confidence: 'high' };
  if (/\bdub(?:bed)?\b/i.test(raw)) return { kind: 'dubbed', confidence: 'high' };
  if (/\b(germany|austria|switzerland|deutschland)\b/i.test(originCountry)) return { kind: 'original', confidence: 'medium' };
  return { kind: 'unknown', confidence: 'low' };
}

// Rank inside "has the preferred language": real audio first, line audio last.
export const KIND_RANK = { original: 0, dual: 1, dubbed: 2, unknown: 3, line: 4, subs: 5, none: 6 };

export const KIND_LABEL = { original: 'Original', dual: 'Dual', dubbed: 'Dub', line: 'Line audio', subs: 'Subs', unknown: '' };
