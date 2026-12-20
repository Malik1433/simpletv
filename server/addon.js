// Stremio stream handler, as a pipeline of stages:
//   sources -> enrich (parse + files) -> dedupe -> filter -> sort -> limit -> format
// Each stage lives in ./pipeline/ and can be tested and replaced on its own.

import { findTorrents } from './sources/index.js';
import { getProvider, PROVIDER_SHORT } from './debrid.js';
import { encodeConfig } from './config.js';
import { enrich } from './pipeline/enrich.js';
import { applyFilters } from './pipeline/filter.js';
import { dedupe } from './pipeline/dedupe.js';
import { sortStreams } from './pipeline/sort.js';
import { limitPerResolution } from './pipeline/limit.js';
import { formatStream } from './pipeline/format.js';
import { log } from './log.js';
import { getDb } from './db.js';

export function filterAndSort(torrents, cfg, cachedMap = new Map(), { season, episode, filesMap = null, originCountry = '' } = {}) {
  const enriched = dedupe(enrich(torrents, { cachedMap, season, episode, filesMap, originCountry }));
  const sorted = sortStreams(applyFilters(enriched, cfg), cfg, { season, episode });
  return limitPerResolution(sorted, cfg.maxReturnPerQuality);
}

export async function getStreams({ type, id, cfg, baseUrl, configToken, useDb = true }) {
  const { torrents, meta } = await findTorrents(type, id, { user: { provider: cfg.provider, key: cfg.providerKey, addons: cfg.addons || [] }, db: useDb ? getDb() : null });
  if (!torrents.length) return [];

  const provider = getProvider(cfg.provider, cfg.providerKey);
  const filesMap = new Map();
  let cachedMap = new Map();
  try {
    cachedMap = await provider.checkCached(torrents.map((t) => t.infoHash), filesMap);
  } catch (err) {
    log.warn('[cache-check]', err.message);
  }

  const [, season, episode] = id.split(':');
  const list = filterAndSort(torrents, cfg, cachedMap, { season, episode, filesMap, originCountry: meta?.country || '' });
  const ctx = { baseUrl, encodedConfig: configToken || encodeConfig(cfg), providerShort: PROVIDER_SHORT[cfg.provider], season, episode, nameTemplate: cfg.nameTemplate, titleTemplate: cfg.titleTemplate };
  return list.map((t) => formatStream(t, ctx));
}
