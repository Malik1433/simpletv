// Stage: drop streams the user's settings exclude.
export function applyFilters(streams, cfg) {
  const maxBytes = cfg.maxSize ? cfg.maxSize * 1024 ** 3 : Infinity;
  return streams
    .filter((t) => cfg.resolutions.includes(t.resolution))
    .filter((t) => !t.quality || !cfg.excludedQualities.includes(t.quality))
    .filter((t) => !t.size || t.size <= maxBytes)
    .filter((t) => !(cfg.disableUncached && t.cached === false))
    .filter((t) => !(cfg.hideLineAudio && t.hindi?.kind === 'line'));
}
