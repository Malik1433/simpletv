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
const SUB_AFTER = String.raw`(?:[ -]?(?:soft|hard|hc)?[ -]?(?:sub(?:s|titles?|bed)?|esubs?|srt))`;

/** Languages that appear only as subtitles ("Hindi Subs", "Sub Hindi", "ESub"). */
export function parseSubtitleLanguages(name) {
  const n = clean(name);
  const out = new Set();
  if (/\be-?subs?\b/i.test(n)) out.add('english');
  const words = { german: GERMAN, english: 'eng(?:lish)?', hindi: HINDI, urdu: URDU, arabic: 'ara(?:bic)?', spanish: 'spa(?:nish)?', french: 'fre(?:nch)?' };
  for (const [lang, w] of Object.entries(words)) {
    if (new RegExp(String.raw`(?:^|[^\p{L}])${w}${SUB_AFTER}(?![\p{L}])`, 'iu').test(n)) out.add(lang);
    if (new RegExp(String.raw`\bsub(?:s|titles?)?[ -:]+${w}(?![\p{L}])`, 'iu').test(n)) out.add(lang);
  }
  return [...out];
}

/** Remove "<lang> subs" phrases so they don't count as audio languages. */
export function stripSubtitlePhrases(name) {
  return clean(name)
    .replace(new RegExp(String.raw`(?:^|[^\p{L}])(?:eng(?:lish)?|${HINDI}|${URDU}|${GERMAN}|ara(?:bic)?|spa(?:nish)?|fre(?:nch)?)${SUB_AFTER}(?![\p{L}])`, 'giu'), ' ')
    .replace(new RegExp(String.raw`\bsub(?:s|titles?)?[ -:]+(?:eng(?:lish)?|${HINDI}|${URDU}|${GERMAN})(?![\p{L}])`, 'giu'), ' ')
    .replace(/\be-?subs?\b/gi, ' ');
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

// Rank inside "has the preferred language": real audio first, line audio last.
export const KIND_RANK = { original: 0, dual: 1, dubbed: 2, unknown: 3, line: 4, subs: 5, none: 6 };

export const KIND_LABEL = { original: 'Original', dual: 'Dual', dubbed: 'Dub', line: 'Line audio', subs: 'Subs', unknown: '' };
