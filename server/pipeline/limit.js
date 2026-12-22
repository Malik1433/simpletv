// Stage: keep at most N streams per resolution (0 = no limit) and optionally cap total results.
export function limitPerResolution(streams, max) {
  if (!max) return streams;
  const counts = {};
  return streams.filter((t) => {
    counts[t.resolution] = (counts[t.resolution] || 0) + 1;
    return counts[t.resolution] <= max;
  });
}

export function limitStreams(streams, { maxPerResolution = 0, maxTotal = 0 } = {}) {
  const perRes = limitPerResolution(streams, maxPerResolution);
  return maxTotal > 0 ? perRes.slice(0, maxTotal) : perRes;
}
