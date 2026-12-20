// Stage: order streams. Resolution (user order) > preferred language > cached >
// exact episode before pack > seeders (log2 bucket) > size.
import { matchesEpisode } from '../parse.js';

export function sortStreams(streams, cfg, { season, episode } = {}) {
  const resOrder = cfg.resolutions;
  const pref = cfg.preferredLang || [];
  const langRank = (t) => {
    const idx = t.languages.map((l) => pref.indexOf(l)).filter((i) => i >= 0);
    return idx.length ? Math.min(...idx) : pref.length;
  };
  const cacheRank = (t) => (t.cached === true ? 0 : t.cached === null ? 1 : 2);
  const packRank = (t) =>
    episode && !matchesEpisode(t.displayTitle, season, episode, { allowPack: false }) && !matchesEpisode(t.title, season, episode, { allowPack: false }) ? 1 : 0;
  const seedBucket = (t) => Math.floor(Math.log2((t.seeders || 0) + 1));
  return [...streams].sort(
    (a, b) =>
      resOrder.indexOf(a.resolution) - resOrder.indexOf(b.resolution) ||
      langRank(a) - langRank(b) ||
      cacheRank(a) - cacheRank(b) ||
      packRank(a) - packRank(b) ||
      seedBucket(b) - seedBucket(a) ||
      (b.size || 0) - (a.size || 0),
  );
}
