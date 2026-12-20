// Stremio stream handler: scrape -> filter -> cache check -> sort -> format.

import { findTorrents } from './scrapers.js';
import { getProvider, PROVIDER_SHORT } from './debrid.js';
import { parseResolution, parseQuality, parseLanguages, parseTags, formatSize, matchesEpisode, LANGUAGES } from './parse.js';
import { encodeConfig } from './config.js';

const RES_LABEL = { '8k': '8K', '4k': '4K', '1440p': '1440p', '1080p': '1080p', '720p': '720p', '480p': '480p', '360p': '360p', unknown: 'SD' };

export function filterAndSort(torrents, cfg, cachedMap = new Map(), { season, episode } = {}) {
  const maxBytes = cfg.maxSize ? cfg.maxSize * 1024 ** 3 : Infinity;
  const resOrder = cfg.resolutions; // user-ordered priority list (also acts as allow-list)
  const enriched = torrents
    .map((t) => ({
      ...t,
      resolution: parseResolution(t.title),
      quality: parseQuality(t.title),
      languages: parseLanguages(t.title),
      tags: parseTags(t.title),
      cached: cachedMap.has(t.infoHash) ? cachedMap.get(t.infoHash) : null,
    }))
    .filter((t) => resOrder.includes(t.resolution))
    .filter((t) => !t.quality || !cfg.excludedQualities.includes(t.quality))
    .filter((t) => !t.size || t.size <= maxBytes)
    .filter((t) => !(cfg.disableUncached && t.cached === false));

  const pref = cfg.preferredLang || [];
  const langRank = (t) => {
    const idx = t.languages.map((l) => pref.indexOf(l)).filter((i) => i >= 0);
    return idx.length ? Math.min(...idx) : pref.length;
  };
  const cacheRank = (t) => (t.cached === true ? 0 : t.cached === null ? 1 : 2);
  const packRank = (t) => (episode && !matchesEpisode(t.title, season, episode, { allowPack: false }) ? 1 : 0);
  const seedBucket = (t) => Math.floor(Math.log2((t.seeders || 0) + 1));

  enriched.sort(
    (a, b) =>
      resOrder.indexOf(a.resolution) - resOrder.indexOf(b.resolution) ||
      langRank(a) - langRank(b) ||
      cacheRank(a) - cacheRank(b) ||
      packRank(a) - packRank(b) ||
      seedBucket(b) - seedBucket(a) ||
      (b.size || 0) - (a.size || 0),
  );

  if (!cfg.maxReturnPerQuality) return enriched;
  const counts = {};
  return enriched.filter((t) => {
    counts[t.resolution] = (counts[t.resolution] || 0) + 1;
    return counts[t.resolution] <= cfg.maxReturnPerQuality;
  });
}

export async function getStreams({ type, id, cfg, baseUrl }) {
  const { torrents } = await findTorrents(type, id);
  if (!torrents.length) return [];

  const provider = getProvider(cfg.provider, cfg.providerKey);
  let cachedMap = new Map();
  try {
    cachedMap = await provider.checkCached(torrents.map((t) => t.infoHash));
  } catch (err) {
    console.warn('[cache-check]', err.message);
  }

  const [, season, episode] = id.split(':');
  const list = filterAndSort(torrents, cfg, cachedMap, { season, episode });
  const encoded = encodeConfig(cfg);
  const short = PROVIDER_SHORT[cfg.provider];

  return list.map((t) => {
    const plus = t.cached === true ? '+' : '';
    const flag = t.cached === true ? '⚡' : t.cached === false ? '⏳' : '';
    const flags = t.languages.map((l) => LANGUAGES[l]).filter(Boolean).join(' ');
    const epPath = season ? `/${season}/${episode}` : '';
    return {
      name: `SimpleTV\n[${short}${plus}] ${RES_LABEL[t.resolution]}${flag ? ` ${flag}` : ''}`,
      title: [
        t.title,
        [t.quality, ...t.tags].filter(Boolean).join(' · '),
        `💾 ${formatSize(t.size)}  👤 ${t.seeders}  ⚙️ ${t.source}`,
        flags,
      ]
        .filter(Boolean)
        .join('\n'),
      url: `${baseUrl}/resolve/${encoded}/${t.infoHash}${epPath}`,
      behaviorHints: {
        bingeGroup: `simpletv|${cfg.provider}|${t.resolution}|${t.quality || ''}`,
        videoSize: t.size || undefined,
        filename: t.title,
        ...(t.cached === true ? { cached: true } : {}),
      },
    };
  });
}
