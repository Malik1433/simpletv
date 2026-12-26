// Stage: drop streams the user's settings exclude.
import { compileSafeRegex } from '../safe-regex.js';

const safe = (src) => {
  try {
    return compileSafeRegex(src);
  } catch {
    return null; // invalid patterns are rejected on save; never crash a stream request
  }
};

export function applyFilters(streams, cfg, { isEpisode = false } = {}) {
  const effectiveMaxGb = isEpisode && cfg.maxSizeEpisode ? cfg.maxSizeEpisode : cfg.maxSize;
  const maxBytes = effectiveMaxGb ? effectiveMaxGb * 1024 ** 3 : Infinity;
  const minBytes = cfg.minSize ? cfg.minSize * 1024 ** 3 : 0;
  const include = cfg.includeKeywords || [];
  const exclude = cfg.excludeKeywords || [];
  const requireRe = safe(cfg.requireRegex);
  const excludeRe = safe(cfg.excludeRegex);
  const noEnc = cfg.excludeEncodes || [];
  const noTags = cfg.excludeTags || [];
  const noAudio = cfg.excludeAudio || [];
  const text = (t) => `${t.title} ${t.displayTitle || ''}`;
  const lower = (t) => text(t).toLowerCase();
  return streams
    .filter((t) => cfg.resolutions.includes(t.resolution))
    .filter((t) => !t.quality || !cfg.excludedQualities.includes(t.quality))
    .filter((t) => !(cfg.excludeUnknownSize && !t.size))
    .filter((t) => !t.size || t.size <= maxBytes)
    .filter((t) => !minBytes || !t.size || t.size >= minBytes)
    .filter((t) => !(cfg.disableUncached && t.cached === false && t.kind !== 'usenet'))
    .filter((t) => !(cfg.hideLineAudio && (t.hindi?.kind === 'line' || t.german?.kind === 'line')))
    .filter((t) => !cfg.minSeeders || t.cached === true || (t.seeders || 0) >= cfg.minSeeders)
    .filter((t) => !t.encode || !noEnc.includes(t.encode))
    .filter((t) => !(t.tags || []).some((g) => noTags.includes(g)))
    .filter((t) => !(t.audio || []).some((a) => noAudio.includes(a)))
    .filter((t) => !(cfg.exclude3D && t.is3d))
    .filter((t) => !(cfg.excludePacks && t.isPack))
    .filter((t) => !include.length || include.some((k) => lower(t).includes(k)))
    .filter((t) => !exclude.some((k) => lower(t).includes(k)))
    .filter((t) => !requireRe || requireRe.test(text(t)))
    .filter((t) => !excludeRe || !excludeRe.test(text(t)));
}
