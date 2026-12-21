// Stremio stream handler, as a pipeline of stages:
//   sources -> enrich (parse + files) -> dedupe -> filter -> sort -> limit -> format
// Each stage lives in ./pipeline/ and can be tested and replaced on its own.

import { findTorrents } from './sources/index.js';
import { getProvider, PROVIDER_SHORT } from './debrid.js';
import { encodeConfig, accounts } from './config.js';
import { enrich } from './pipeline/enrich.js';
import { applyFilters } from './pipeline/filter.js';
import { dedupe } from './pipeline/dedupe.js';
import { sortStreams } from './pipeline/sort.js';
import { limitPerResolution } from './pipeline/limit.js';
import { formatStream } from './pipeline/format.js';
import { log } from './log.js';
import { inc, observe } from './metrics.js';
import { fileMatchesContent } from './content-match.js';
import { getDbSafe } from './db.js';

export function filterAndSort(torrents, cfg, cachedMap = new Map(), { season, episode, filesMap = null, originCountry = '', matchContent } = {}) {
  const parsed = enrich(torrents, { cachedMap, season, episode, filesMap, originCountry, matchContent });
  const enriched = dedupe(parsed);
  inc('match.rejected_file', torrents.length - parsed.length);
  inc('stream.duplicates_removed', parsed.length - enriched.length);
  const sorted = sortStreams(applyFilters(enriched, cfg), cfg, { season, episode });
  return limitPerResolution(sorted, cfg.maxReturnPerQuality);
}

export async function getStreams({ type, id, cfg, baseUrl, configToken, useDb = true }) {
  const discoveryStart = Date.now();
  const { torrents, meta } = await findTorrents(type, id, { user: { provider: cfg.provider, key: cfg.providerKey, addons: cfg.addons || [] }, db: useDb ? getDbSafe() : null, requireMetadata: true });
  observe('discovery', Date.now() - discoveryStart);
  if (!torrents.length) return [];

  // Check every debrid account in parallel. Each torrent plays from the first
  // account (in the user's order) that has it cached, else from the primary.
  const hashes = torrents.map((t) => t.infoHash);
  const accts = accounts(cfg);
  const cacheStart = Date.now();
  const checks = await Promise.all(
    accts.map(async (a) => {
      const filesMap = new Map();
      try {
        return { cachedMap: await getProvider(a.provider, a.providerKey).checkCached(hashes, filesMap), filesMap };
      } catch (err) {
        log.warn('[cache-check]', a.provider, err.message);
        return { cachedMap: new Map(), filesMap };
      }
    }),
  );
  observe('debrid.cache_check', Date.now() - cacheStart);
  const cachedMap = new Map();
  const filesMap = new Map();
  const pick = new Map(); // hash -> account index
  for (const h of hashes) {
    let idx = checks.findIndex((c) => c.cachedMap.get(h) === true);
    if (idx < 0) idx = 0;
    pick.set(h, idx);
    const c = checks[idx];
    cachedMap.set(h, c.cachedMap.has(h) ? c.cachedMap.get(h) : null);
    if (c.filesMap.has(h)) filesMap.set(h, c.filesMap.get(h));
  }

  const [, season, episode] = id.split(':');
  const list = filterAndSort(torrents, cfg, cachedMap, { season, episode, filesMap, originCountry: meta?.country || '', matchContent: f => fileMatchesContent(f, meta, type) });
  const ctx = { baseUrl, contentId: id, encodedConfig: configToken || encodeConfig(cfg), providerShort: PROVIDER_SHORT[cfg.provider], season, episode, nameTemplate: cfg.nameTemplate, titleTemplate: cfg.titleTemplate };
  return list.map((t) => {
    const idx = pick.get(t.infoHash) || 0;
    if (!idx) return formatStream(t, ctx);
    const s = formatStream(t, { ...ctx, providerShort: PROVIDER_SHORT[accts[idx].provider] });
    return { ...s, url: `${s.url}&p=${idx}` };
  });
}
