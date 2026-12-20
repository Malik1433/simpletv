// Stage: keep at most N streams per resolution (0 = no limit).
export function limitPerResolution(streams, max) {
  if (!max) return streams;
  const counts = {};
  return streams.filter((t) => {
    counts[t.resolution] = (counts[t.resolution] || 0) + 1;
    return counts[t.resolution] <= max;
  });
}
