// Stremio stream handler, as a pipeline of stages:
//   sources -> enrich (parse + files) -> dedupe -> filter -> sort -> limit -> format
// Each stage lives in ./pipeline/ and can be tested and replaced on its own.

import { knownTracks } from './track-probe.js';
import { accountTag } from './account-tag.js';
import { invalidFile } from './unplayable.js';
import { findTorrents } from './sources/index.js';
import { getProvider, checkStremThruCache, PROVIDER_SHORT } from './debrid.js';
import { encodeConfig, accounts, QUALITIES } from './config.js';
import { enrich } from './pipeline/enrich.js';
import { applyFilters } from './pipeline/filter.js';
import { dedupe } from './pipeline/dedupe.js';
import { sortStreams } from './pipeline/sort.js';
import { limitStreams } from './pipeline/limit.js';
import { formatStream } from './pipeline/format.js';
import { log } from './log.js';
import { inc, observe } from './metrics.js';
import { fileMatchesContent } from './content-match.js';
import { getDbSafe } from './db.js';

function parseRuntimeMin(runtime) {
  if (typeof runtime === 'number' && runtime > 0) return runtime;
  const m = String(runtime || '').match(/(\d+)/);
  return m ? Number(m[1]) : 0;
}

export function filterAndSort(torrents, cfg, cachedMap = new Map(), { season, episode, filesMap = null, originCountry = '', runtimeMin = 0, matchContent } = {}) {
  const parsed = enrich(torrents, { cachedMap, season, episode, filesMap, originCountry, runtimeMin, matchContent });
  const enriched = dedupe(parsed, cfg.dedupeMode || 'smart');
  inc('match.rejected_file', torrents.length - parsed.length);
  inc('stream.duplicates_removed', parsed.length - enriched.length);
  const sorted = sortStreams(applyFilters(enriched, cfg, { isEpisode: Boolean(season && episode) }), cfg, { season, episode });
  return limitStreams(sorted, { maxPerResolution: cfg.maxReturnPerQuality, maxTotal: cfg.maxTotalResults });
}

export async function getStreams(request) {
  const { type, id, cfg, useDb = true, onPartial } = request;
  const start = Date.now();
  // Only TorBox has the file-aware cache needed to validate a partial list
  // without re-querying the same items when more releases arrive.
  const hasTorBox = accounts(cfg).some((a) => a.provider === 'torbox' && a.providerKey);
  const quick = cfg.provider === 'torbox';
  let batch = await findTorrents(type, id, {
    user: { provider: cfg.provider, key: cfg.providerKey, addons: cfg.addons || [],
      usenetEnabled: hasTorBox,
      userNewznab: cfg.userNewznab || [],
      preferredLang: cfg.preferredLang || [],
      langFirst: Boolean(cfg.langFirst || cfg.sortOrder?.[0] === 'language'),
      hasCustomSort: Boolean(cfg.sortOrder?.length),
      includeAioInstant: cfg.includeAioInstant && request.configToken?.startsWith('c_') },
    db: useDb ? getDbSafe() : null, requireMetadata: true, previewMs: quick ? 1100 : 0,
  });
  const recordDiscoveryLatency = (ms) => {
    observe('discovery', ms);
    if (batch.mode === 'cold') {
      observe(batch.joinedInFlight ? 'discovery.cold_inflight' : 'discovery.cold_fresh', ms);
    } else if (batch.mode === 'stale') {
      observe(batch.joinedInFlight ? 'discovery.stale_inflight' : 'discovery.stale_refresh', ms);
    } else if (batch.mode === 'warm') {
      observe('discovery.warm', ms);
    }
    if (batch.joinedInFlight) {
      observe('discovery.inflight', ms);
    }
  };
  const finish = (streams, { isEarly = false } = {}) => {
    if (isEarly || batch.partial) {
      const reason = !streams.length
        ? 'partial_empty'
        : isEarly
          ? 'early_preview'
          : batch.partialReason === 'public_deadline'
            ? 'public_deadline'
            : 'library_deadline';
      inc('stream.partial');
      inc('stream.partial_reason.' + reason);
      onPartial?.(reason);
      if (batch.partial) {
        inc(streams.length ? 'stream.partial_links' : 'stream.partial_empty');
      }
    }
    const elapsed = Date.now() - start;
    observe('stream.' + (batch.mode || 'unavailable'), elapsed);
    if (batch.mode === 'cold') {
      observe(batch.joinedInFlight ? 'stream.cold_inflight' : 'stream.cold_fresh', elapsed);
    } else if (batch.mode === 'stale') {
      observe(batch.joinedInFlight ? 'stream.stale_inflight' : 'stream.stale_refresh', elapsed);
    }
    if (batch.joinedInFlight) {
      observe('stream.inflight', elapsed);
    }
    return streams;
  };
  if (batch.complete) {
    const previewAt = Date.now();
    const preview = await prepareStreams(batch, request, true, batch.libraryOnly || batch.publicOnly || batch.privateUsenetWarm);
    let early = preview?.good && !batch.pendingAddons ? preview.streams : null;
    if (preview && (!preview.good || batch.pendingAddons)) {
      const final = await batch.waitForTail();
      if (final) {
        batch = final;
      } else {
        inc('stream.public_tail');
        early = preview.streams;
      }
    }
    if (early) {
      inc('stream.early');
      recordDiscoveryLatency(previewAt - start);
      return finish(early, { isEarly: true });
    }
    inc('stream.waited_for_more');
    if (batch.complete) batch = await batch.complete;
  }
  recordDiscoveryLatency(Date.now() - start);
  const preferred = cfg.preferredLang?.[0];
  const langLeads = Boolean(cfg.langFirst || cfg.sortOrder?.[0] === 'language');
  let prepared = await prepareStreams(batch, request, false);
  if (batch.waitForLibrary && (!prepared.streams.length || (langLeads && preferred && !prepared.hasPreferred))) {
    const extended = await batch.waitForLibrary(1850);
    if (extended) {
      batch = extended;
      prepared = await prepareStreams(batch, request, false);
    }
  }
  return finish(prepared.streams);
}

const HDR_ORDER = ['DV', 'HDR10+', 'HDR'];
const AUDIO_ORDER = ['Atmos', 'DTS:X', 'TrueHD', 'DTS-HD MA', 'FLAC', 'DTS-HD', 'DD+', 'DTS', 'DD'];

function previewSatisfiesCriteria(cached, cfg, isEpisode = false) {
  const preferred = cfg.preferredLang?.[0];
  const top = cfg.resolutions[0];
  const order = cfg.sortOrder || [];
  const topRes = (t) => t.resolution === top || (top === '8k' && t.resolution === '4k');
  const langOk = (t) => !preferred || t.languages.includes(preferred);
  if (!order.length) return cached.some((t) => topRes(t) && langOk(t));
  if (order.includes('size') || order.includes('seeders')) return false;
  const excludedQ = cfg.excludedQualities || [];
  const excludeTags = cfg.excludeTags || [];
  const excludeAudio = cfg.excludeAudio || [];
  const topQuality = QUALITIES.find((q) => !excludedQ.includes(q));
  const topHdr = HDR_ORDER.find((g) => !excludeTags.includes(g));
  const topAudio = AUDIO_ORDER.find((a) => !excludeAudio.includes(a));
  const satisfiesKey = (t, key) => {
    if (key === 'resolution') return topRes(t);
    if (key === 'quality') return !topQuality || t.quality === topQuality;
    if (key === 'hdr') return !topHdr || Boolean(t.tags?.includes(topHdr));
    if (key === 'audio') return !topAudio || Boolean(t.audio?.includes(topAudio));
    if (key === 'language') return langOk(t);
    if (key === 'episode') return !isEpisode || !t.isPack;
    if (key === 'cached') return t.cached === true;
    return false;
  };
  return cached.some((t) => langOk(t) && order.every((k) => satisfiesKey(t, k)));
}

async function prepareStreams({ torrents, meta, direct = [], usenet = [], mode }, { type, id, cfg, baseUrl, configToken, useDb = true }, preview, allowVerified = false) {
  if (!torrents.length && !direct.length && !usenet.length) return preview ? null : { streams: [], hasPreferred: false };

  // Check every debrid account in parallel. Each torrent plays from the first
  // account (in the user's order) that has it cached, else from the primary.
  const hashes = torrents.map((t) => t.infoHash);
  const accts = accounts(cfg);
  const tbIdx = usenet.length ? accts.findIndex((a) => a.provider === 'torbox' && a.providerKey) : -1;
  const usenetHashes = tbIdx >= 0 ? usenet.map((u) => u.nzbHash) : [];
  const usenetAltHashesMap = new Map();
  if (tbIdx >= 0) {
    for (const u of usenet) {
      if (u.altHashes?.length) usenetAltHashesMap.set(u.nzbHash, u.altHashes);
    }
  }
  const usenetFilesMap = new Map();
  const db = useDb ? getDbSafe() : null;
  const cacheStart = Date.now();
  const usenetCheckPromise = tbIdx >= 0 && usenetHashes.length
    ? getProvider('torbox', accts[tbIdx].providerKey).checkUsenetCached(usenetHashes, usenetFilesMap, usenetAltHashesMap).catch(() => new Map())
    : Promise.resolve(new Map());
  const [checks, usenetCachedMap] = await Promise.all([
    Promise.all(
      accts.map(async (a) => {
        const filesMap = new Map();
        let cachedMap = new Map();
        try {
          cachedMap = await getProvider(a.provider, a.providerKey).checkCached(hashes, filesMap);
        } catch (err) {
          log.warn('[cache-check]', a.provider, err.message);
        }
        if (a.provider === 'torbox') {
          for (const t of torrents) {
            if (t.tbCached === true && cachedMap.get(t.infoHash) !== true) {
              cachedMap.set(t.infoHash, true);
            }
          }
        }
        if (a.provider !== 'p2p') {
          const unknown = hashes.filter((h) => !cachedMap.has(h) || cachedMap.get(h) === null);
          if (unknown.length && db) {
            try {
              const local = db.cache.get(a.provider, 'shared', unknown, { maxAgeMs: 24 * 3600_000 });
              for (const [h, info] of local) {
                if (info.cached) cachedMap.set(h, true);
              }
            } catch {
              // Shared cache lookup is best-effort.
            }
          }
          if (cfg.useStremThruCache) {
            const seedByHash = new Map(torrents.map((t) => [t.infoHash, t.seeders || 0]));
            const stillUnknown = hashes
              .filter((h) => !cachedMap.has(h) || cachedMap.get(h) === null)
              .sort((h1, h2) => (seedByHash.get(h2) || 0) - (seedByHash.get(h1) || 0));
            if (stillUnknown.length) {
              const st = await checkStremThruCache(a.provider, stillUnknown);
              for (const [h, val] of st) {
                if (val === true) cachedMap.set(h, true);
              }
            }
          }
        }
        return { cachedMap, filesMap };
      }),
    ),
    usenetCheckPromise,
  ]);
  observe('debrid.cache_check', Date.now() - cacheStart);
  const cachedMap = new Map();
  const filesMap = new Map();
  const pick = new Map(); // hash -> account index
  const tags = accts.map(a => accountTag(a.provider, a.providerKey));
  for (const h of hashes) {
    const allowed = tags.map(tag => !invalidFile(tag, id, h));
    let idx = checks.findIndex((c, i) => allowed[i] && c.cachedMap.get(h) === true);
    if (idx < 0) idx = allowed.indexOf(true);
    if (idx < 0) {
      inc('stream.invalid_file_hidden');
      continue;
    }
    if (cfg.disableUncached && accts[idx].provider === 'torbox' && checks[idx].cachedMap.get(h) !== true) {
      inc('stream.unconfirmed_hidden');
      continue;
    }
    pick.set(h, idx);
    const c = checks[idx];
    cachedMap.set(h, c.cachedMap.has(h) ? c.cachedMap.get(h) : null);
    if (c.filesMap.has(h)) {
      const files = c.filesMap.get(h);
      filesMap.set(h, cfg.verifyTracks && cfg.disableUncached && accts[idx].provider === 'torbox'
        ? files.map(f => ({...f, tracks:knownTracks(tags[idx], h, f.id)})) : files);
    }
  }

  const [, season, episode] = id.split(':');
  const candidates = torrents.filter(t => pick.has(t.infoHash));
  if (tbIdx >= 0) {
    for (const u of usenet) {
      const cachedState = u.tbCached === true
        ? true
        : (usenetCachedMap.has(u.nzbHash) ? usenetCachedMap.get(u.nzbHash) : null);
      if (cfg.disableUncached && cachedState !== true) {
        inc('stream.unconfirmed_hidden');
        continue;
      }
      pick.set(u.nzbHash, tbIdx);
      cachedMap.set(u.nzbHash, cachedState);
      if (usenetFilesMap.has(u.nzbHash)) {
        const files = usenetFilesMap.get(u.nzbHash);
        filesMap.set(u.nzbHash, cfg.verifyTracks && cfg.disableUncached
          ? files.map((f) => ({ ...f, tracks: knownTracks(tags[tbIdx], u.nzbHash, f.id) }))
          : files);
      }
      candidates.push(u);
    }
  }
  // These inputs have no torrent hash and are never sent to a debrid provider.
  candidates.push(...direct);
  const runtimeMin = parseRuntimeMin(meta?.runtime);
  const list = filterAndSort(candidates, cfg, cachedMap, { season, episode, filesMap, originCountry: meta?.country || '', runtimeMin, matchContent: f => fileMatchesContent(f, meta, type) });
  let good = false;
  if (preview) {
    const cached = list.filter((t) => t.cached === true && (
      t.kind === 'usenet' ||
      filesMap.get(t.infoHash)?.length ||
      accts[pick.get(t.infoHash) || 0]?.provider !== 'torbox'
    ));
    const preferred = cfg.preferredLang?.[0];
    const hasCustomSort = Boolean(cfg.sortOrder?.length);
    const langLeads = Boolean(cfg.langFirst || cfg.sortOrder?.[0] === 'language');
    const isEpisode = Boolean(season && episode);
    // Leave room for better late matches matching active sortOrder / language preferences.
    good = previewSatisfiesCriteria(cached, cfg, isEpisode);
    if (!cached.length) return null;
    if (allowVerified && !hasCustomSort && (cached.length === list.length || (!cfg.disableUncached && cached.length >= 3)) &&
        (!langLeads || !preferred || cached.some((t) => t.languages.includes(preferred)))) {
      good = true;
      inc('stream.verified_index');
    } else if (cached.length < 3) {
      if (mode !== 'warm' && !allowVerified) return null;
      good = false;
    }
    // Keep an explicit language-first choice, even when the last source is slow.
    if (!good && langLeads && preferred && !cached.some((t) => t.languages.includes(preferred))) return null;
  }
  const ctx = { baseUrl, contentId: id, verifyTracks: cfg.verifyTracks, encodedConfig: configToken || encodeConfig(cfg), providerShort: PROVIDER_SHORT[cfg.provider], season, episode, nameTemplate: cfg.nameTemplate, titleTemplate: cfg.titleTemplate };
  const streams = list.map((t) => {
    if (t.directUrl) {
      const result = formatStream(t, { ...ctx, providerShort: 'AIO' });
      return {
        name: 'AIOStreams (Instant TB) · ' + result.name,
        title: result.title,
        url: t.directUrl,
        behaviorHints: { filename: t.displayTitle, videoSize: t.size || undefined },
      };
    }
    const idx = pick.get(t.kind === 'usenet' ? t.nzbHash : t.infoHash) || 0;
    if (!idx) return formatStream(t, ctx);
    const s = formatStream(t, { ...ctx, providerShort: PROVIDER_SHORT[accts[idx].provider] });
    return { ...s, url: `${s.url}&p=${idx}` };
  });
  const preferred = cfg.preferredLang?.[0];
  const hasPreferred = Boolean(preferred && list.some((t) => t.languages.includes(preferred)));
  return preview ? { streams, good } : { streams, hasPreferred };
}
