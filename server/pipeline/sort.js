// Stage: order streams.
// Classic order:  resolution (user order) > preferred language > cached > exact episode before pack > seeders (log2 bucket) > size.
// langFirst:      language moves in front of resolution.
// sortOrder:      the user's own stack of criteria (see SORT_KEYS); anything not
//                 listed keeps the classic order as tie-breaker.
// Inside a preferred Hindi/Urdu match, real audio beats dubs and line audio:
// original > dual > dub > unknown > line.
import { matchesEpisode } from '../parse.js';
import { KIND_RANK } from '../lang.js';
import { QUALITIES } from '../config.js';

const CLASSIC = ['resolution', 'language', 'cached', 'episode', 'seeders', 'size'];

export function sortStreams(streams, cfg, { season, episode } = {}) {
  const resOrder = cfg.resolutions;
  const pref = cfg.preferredLang || [];
  const langRank = (t) => {
    const idx = t.languages.map((l) => pref.indexOf(l)).filter((i) => i >= 0);
    return idx.length ? Math.min(...idx) : pref.length;
  };
  const kindRank = (t) => {
    const best = t.languages.filter((l) => pref.includes(l)).sort((a, b) => pref.indexOf(a) - pref.indexOf(b))[0];
    const info = best === 'hindi' ? t.hindi : best === 'urdu' ? t.urdu : best === 'german' ? t.german : null;
    return info ? (KIND_RANK[info.kind] ?? 3) : 3;
  };
  const seedBucket = (t) => Math.floor(Math.log2((t.seeders || 0) + 1));
  const qRank = (t) => (t.quality ? QUALITIES.indexOf(t.quality) : QUALITIES.length);
  const rank = (values, order) => {
    const index = order.findIndex(v => values?.includes(v));
    return index < 0 ? order.length : index;
  };
  const hdr = ['DV', 'HDR10+', 'HDR'];
  const audio = ['Atmos', 'DTS:X', 'TrueHD', 'DTS-HD MA', 'FLAC', 'DTS-HD', 'DD+', 'DTS', 'DD'];
  const cmp = {
    hdr: (a, b) => rank(a.tags, hdr) - rank(b.tags, hdr),
    audio: (a, b) => rank(a.audio, audio) - rank(b.audio, audio),
    resolution: (a, b) => resOrder.indexOf(a.resolution) - resOrder.indexOf(b.resolution),
    language: (a, b) => langRank(a) - langRank(b) || kindRank(a) - kindRank(b),
    cached: (a, b) => rankCached(a) - rankCached(b),
    quality: (a, b) => qRank(a) - qRank(b),
    episode: (a, b) => packRank(a) - packRank(b),
    seeders: (a, b) => seedBucket(b) - seedBucket(a),
    size: (a, b) => (b.size || 0) - (a.size || 0),
  };
  function rankCached(t) {
    return t.cached === true ? 0 : t.cached === null || t.cached === undefined ? 1 : 2;
  }
  function packRank(t) {
    return episode && !matchesEpisode(t.displayTitle, season, episode, { allowPack: false }) && !matchesEpisode(t.title, season, episode, { allowPack: false }) ? 1 : 0;
  }
  let order = CLASSIC;
  if (cfg.sortOrder?.length) order = [...cfg.sortOrder, ...CLASSIC.filter((k) => !cfg.sortOrder.includes(k))];
  else if (cfg.langFirst) order = ['language', 'resolution', ...CLASSIC.slice(2)];
  const chain = order.map((k) => cmp[k]).filter(Boolean);
  return [...streams].sort((a, b) => {
    for (const c of chain) {
      const d = c(a, b);
      if (d) return d;
    }
    return 0;
  });
}
