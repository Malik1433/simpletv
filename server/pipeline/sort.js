// Stage: order streams.
// Default:     resolution (user order) > preferred language > cached > exact episode before pack > seeders (log2 bucket) > size.
// langFirst:   preferred language > resolution > ...
// Inside a preferred Hindi/Urdu match, real audio beats dubs and line audio:
// original > dual > dub > unknown > line.
import { matchesEpisode } from '../parse.js';
import { KIND_RANK } from '../lang.js';

export function sortStreams(streams, cfg, { season, episode } = {}) {
  const resOrder = cfg.resolutions;
  const pref = cfg.preferredLang || [];
  const langRank = (t) => {
    const idx = t.languages.map((l) => pref.indexOf(l)).filter((i) => i >= 0);
    return idx.length ? Math.min(...idx) : pref.length;
  };
  const kindRank = (t) => {
    const best = t.languages.filter((l) => pref.includes(l)).sort((a, b) => pref.indexOf(a) - pref.indexOf(b))[0];
    const info = best === 'hindi' ? t.hindi : best === 'urdu' ? t.urdu : null;
    return info ? (KIND_RANK[info.kind] ?? 3) : 3;
  };
  const resRank = (t) => resOrder.indexOf(t.resolution);
  const cacheRank = (t) => (t.cached === true ? 0 : t.cached === null ? 1 : 2);
  const packRank = (t) =>
    episode && !matchesEpisode(t.displayTitle, season, episode, { allowPack: false }) && !matchesEpisode(t.title, season, episode, { allowPack: false }) ? 1 : 0;
  const seedBucket = (t) => Math.floor(Math.log2((t.seeders || 0) + 1));
  const first = cfg.langFirst
    ? (a, b) => langRank(a) - langRank(b) || kindRank(a) - kindRank(b) || resRank(a) - resRank(b)
    : (a, b) => resRank(a) - resRank(b) || langRank(a) - langRank(b) || kindRank(a) - kindRank(b);
  return [...streams].sort(
    (a, b) =>
      first(a, b) ||
      cacheRank(a) - cacheRank(b) ||
      packRank(a) - packRank(b) ||
      seedBucket(b) - seedBucket(a) ||
      (b.size || 0) - (a.size || 0),
  );
}
