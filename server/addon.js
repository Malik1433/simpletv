// Stremio stream handler: scrape -> filter -> cache check -> sort -> format.

import { findTorrents } from './scrapers.js';
import { getProvider, PROVIDER_SHORT } from './debrid.js';
import { parseResolution, parseQuality, parseLanguages, parseAudioLabel, parseTags, formatSize, matchesEpisode, pickFile, cleanDisplayTitle, LANGUAGES } from './parse.js';
import { encodeConfig } from './config.js';

const RES_LABEL = { '8k': '8k', '4k': '4k', '1440p': '1440p', '1080p': '1080p', '720p': '720p', '480p': '480p', '360p': '360p', unknown: 'SD' };

function formatNameSuffix(t) {
  const resText = RES_LABEL[t.resolution] || '';
  const videoFlags = [];
  if (t.tags.includes('DV')) videoFlags.push('DV');
  if (t.tags.includes('HDR10+')) videoFlags.push('HDR10+');
  else if (t.tags.includes('HDR')) videoFlags.push('HDR');
  const qBadge =
    t.quality === 'BluRay REMUX'
      ? 'REMUX'
      : t.resolution === 'unknown' && t.quality
        ? t.quality
        : '';
  const parts = [resText !== 'SD' ? resText : '', videoFlags.join('|'), qBadge].filter(Boolean);
  return parts.length ? ` ${parts.join(' ')}` : '';
}

export function filterAndSort(torrents, cfg, cachedMap = new Map(), { season, episode, filesMap = null } = {}) {
  const maxBytes = cfg.maxSize ? cfg.maxSize * 1024 ** 3 : Infinity;
  const resOrder = cfg.resolutions; // user-ordered priority list (also acts as allow-list)
  const enriched = [];
  for (const t of torrents) {
    let displayTitle = t.title;
    let size = t.size;
    let isPack = false;
    if (filesMap && filesMap.has(t.infoHash)) {
      const files = filesMap.get(t.infoHash);
      const picked = pickFile(files, { season, episode });
      if (!picked) continue; // drop fake/non-video cached torrents (e.g. .exe)
      isPack = files.length > 1;
      if (isPack || !displayTitle) displayTitle = picked.name || displayTitle;
      if (picked.size) size = picked.size;
    }
    const metaText = isPack ? `${t.title} ${displayTitle}` : t.title;
    displayTitle = cleanDisplayTitle(displayTitle);
    enriched.push({
      ...t,
      displayTitle,
      size,
      isPack,
      resolution: parseResolution(metaText),
      quality: parseQuality(metaText),
      languages: parseLanguages(metaText),
      audioLabel: parseAudioLabel(metaText),
      tags: parseTags(metaText),
      cached: cachedMap.has(t.infoHash) ? cachedMap.get(t.infoHash) : null,
    });
  }

  const filtered = enriched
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
  const packRank = (t) => (episode && !matchesEpisode(t.displayTitle, season, episode, { allowPack: false }) && !matchesEpisode(t.title, season, episode, { allowPack: false }) ? 1 : 0);
  const seedBucket = (t) => Math.floor(Math.log2((t.seeders || 0) + 1));

  filtered.sort(
    (a, b) =>
      resOrder.indexOf(a.resolution) - resOrder.indexOf(b.resolution) ||
      langRank(a) - langRank(b) ||
      cacheRank(a) - cacheRank(b) ||
      packRank(a) - packRank(b) ||
      seedBucket(b) - seedBucket(a) ||
      (b.size || 0) - (a.size || 0),
  );

  if (!cfg.maxReturnPerQuality) return filtered;
  const counts = {};
  return filtered.filter((t) => {
    counts[t.resolution] = (counts[t.resolution] || 0) + 1;
    return counts[t.resolution] <= cfg.maxReturnPerQuality;
  });
}

export async function getStreams({ type, id, cfg, baseUrl }) {
  const { torrents } = await findTorrents(type, id);
  if (!torrents.length) return [];

  const provider = getProvider(cfg.provider, cfg.providerKey);
  const filesMap = new Map();
  let cachedMap = new Map();
  try {
    cachedMap = await provider.checkCached(torrents.map((t) => t.infoHash), filesMap);
  } catch (err) {
    console.warn('[cache-check]', err.message);
  }

  const [, season, episode] = id.split(':');
  const list = filterAndSort(torrents, cfg, cachedMap, { season, episode, filesMap });
  const encoded = encodeConfig(cfg);
  const short = PROVIDER_SHORT[cfg.provider];

  return list.map((t) => {
    const isCached = t.cached === true;
    const badge = isCached ? `[${short} ⚡] ` : `[${short}] `;
    const resPart = RES_LABEL[t.resolution] || 'SD';
    const metaParts = [
      isCached ? '⚡' : '',
      t.isPack ? '📦' : '',
      `📺 ${resPart}`,
      `💾 ${formatSize(t.size)}`,
      isCached ? '' : `👤 ${t.seeders || '???'}`,
    ].filter(Boolean);
    const flags = [...new Set(t.languages.map((l) => LANGUAGES[l]).filter(Boolean))];
    const langParts = [t.audioLabel || '', ...flags].filter(Boolean);
    const epPath = season ? `/${season}/${episode}` : '';
    return {
      name: `${badge}\nSimpleTV${formatNameSuffix(t)}`,
      title: [
        t.displayTitle,
        `${isCached ? '' : ' '}${metaParts.join(' ')}  `,
        langParts.length ? `🌐 ${langParts.join('|')}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
      url: `${baseUrl}/resolve/${encoded}/${t.infoHash}${epPath}`,
      behaviorHints: {
        bingeGroup: `simpletv-${t.infoHash}`,
        videoSize: t.size || undefined,
        filename: t.displayTitle,
        ...(isCached ? { cached: true } : {}),
      },
    };
  });
}
