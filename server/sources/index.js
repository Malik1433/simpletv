// Source registry. A source plugin is { id, byImdb?, tasks(ctx) -> [{ label, run }] }.
// Every task's run() resolves to torrents shaped { infoHash, title, size, seeders, source }.
// A new source is one file in this folder plus one line in SOURCES.

import crypto from 'node:crypto';
import { accountTag } from '../account-tag.js';
import { matchesEpisode, parseLanguages } from '../parse.js';
import { episodeAvailable, matchesTitle, validContentId } from '../content-match.js';
import { inc } from '../metrics.js';
import { log } from '../log.js';
import { getMeta } from './meta.js';
import { settle, titleVariants } from './util.js';
import torrentio from './torrentio.js';
import zilean from './zilean.js';
import yts from './yts.js';
import eztv from './eztv.js';
import tpb from './tpb.js';
import solidtorrents from './solidtorrents.js';
import knaben from './knaben.js';
import torrentscsv from './torrentscsv.js';
import torboxSearch, { torboxSearchMode } from './torbox-search.js';
import addons from './addons.js';
import torznab from './torznab.js';
import stremthruTorz from './stremthru-torz.js';
import comet from './comet.js';
import torrentsdb from './torrentsdb.js';
import peerflix from './peerflix.js';
import nyaa from './nyaa.js';
import therarbg from './therarbg.js';
import torrentdownloads from './torrentdownloads.js';
import limetorrents from './limetorrents.js';
import bitsearch from './bitsearch.js';
import newznab, { newznabEndpoints } from './newznab.js';

export { getMeta };

export const SOURCES = [torrentio, zilean, yts, eztv, tpb, solidtorrents, knaben, torrentscsv, torznab, stremthruTorz, torrentsdb, peerflix, nyaa, therarbg, torrentdownloads, limetorrents, bitsearch, comet, torboxSearch, newznab, addons];

/** Everything a source needs to build its queries for one Stremio id. */
export function buildContext(type, id, meta, user = null) {
  const [imdbId, season, episode] = id.split(':');
  const name = meta?.name || '';
  const year = meta?.year ? String(meta.year).slice(0, 4) : '';
  const variants = name ? titleVariants(name) : [];
  if (type === 'movie' && name) {
    const aliases = [meta.originalTitle, ...(Array.isArray(meta.aliases) ? meta.aliases : [])];
    for (const alias of aliases) {
      if (variants.length >= 3) break;
      if (typeof alias !== 'string' || alias.length > 120 || !alias.trim()) continue;
      const v = titleVariants(alias)[0];
      if (v && !variants.some(n => n.toLowerCase() === v.toLowerCase())) variants.push(v);
    }
  }
  const ctx = { type, id, imdbId, season, episode, meta, name, year, variants, movieQueries: [], user };
  if (type === 'movie') {
    ctx.movieQueries = variants.map((v) => (year ? `${v} ${year}` : v));
  } else {
    const s = String(season).padStart(2, '0');
    const e = String(episode).padStart(2, '0');
    ctx.episodeQuery = `${name} S${s}E${e}`;
    ctx.seasonQuery = `${name} S${s}`;
    const aliasEpisodeQueries = [];
    if (name) {
      const aliases = [meta?.originalTitle, ...(Array.isArray(meta?.aliases) ? meta.aliases : [])];
      for (const alias of aliases) {
        if (aliasEpisodeQueries.length >= 2) break;
        if (typeof alias !== 'string' || alias.length > 100 || !alias.trim() || !/[a-zA-Z]{2}/.test(alias)) continue;
        const v = titleVariants(alias)[0];
        if (!v || v.toLowerCase() === name.toLowerCase()) continue;
        const q = `${v} S${s}E${e}`;
        if (!aliasEpisodeQueries.some((x) => x.toLowerCase() === q.toLowerCase())) aliasEpisodeQueries.push(q);
      }
    }
    ctx.aliasEpisodeQueries = aliasEpisodeQueries;
  }
  return ctx;
}

const JUNK_EXT = /\.(exe|msi|bat|cmd|scr|vbs|ps1|apk|dmg|iso|zip|rar|7z)\b/i;

/** Keep valid, on-topic torrents and merge duplicates (most seeders wins). */
export function mergeResults(all, ctx) {
  const byHash = new Map();
  for (const t of all) {
    if (!/^[a-f0-9]{40}$/.test(t.infoHash)) continue;
    if (JUNK_EXT.test(t.title)) continue;
    const metadata = ctx.meta || { name: ctx.name, year: ctx.year };
    if (ctx.name && !matchesTitle(t.title, metadata, ctx.type) && !(t.releaseTitle && matchesTitle(t.releaseTitle, metadata, ctx.type))) {
      inc('match.rejected_title');
      continue;
    }
    if (ctx.type === 'series' && !matchesEpisode(t.title, ctx.season, ctx.episode)) {
      inc('match.rejected_episode');
      continue;
    }
    const prev = byHash.get(t.infoHash);
    const best = !prev || t.seeders > prev.seeders ? t : prev;
    const labels = best.audioLabels || prev?.audioLabels || t.audioLabels;
    const rel = best.releaseTitle || prev?.releaseTitle || t.releaseTitle;
    if ((labels && !best.audioLabels) || (rel && !best.releaseTitle)) {
      byHash.set(t.infoHash, {
        ...best,
        ...(labels && !best.audioLabels ? { audioLabels: labels } : {}),
        ...(rel && !best.releaseTitle ? { releaseTitle: rel } : {}),
      });
    } else {
      byHash.set(t.infoHash, best);
    }
  }
  return [...byHash.values()];
}

/** Keep valid, on-topic Usenet NZB results and merge duplicates by MD5 hash (highest grabs wins). */
export function mergeUsenet(all, ctx) {
  const byHash = new Map();
  const metadata = ctx.meta || { name: ctx.name, year: ctx.year };
  for (const t of all) {
    if (t?.kind !== 'usenet') continue;
    if (!/^[a-f0-9]{32}$/.test(String(t.nzbHash || ''))) continue;
    if (JUNK_EXT.test(t.title)) continue;
    if (!t.byImdb && ctx.name && !matchesTitle(t.title, metadata, ctx.type)) {
      inc('match.rejected_title');
      continue;
    }
    if (ctx.type === 'series' && !matchesEpisode(t.title, ctx.season, ctx.episode)) {
      inc('match.rejected_episode');
      continue;
    }
    const prev = byHash.get(t.nzbHash);
    if (!prev || (t.seeders || 0) > (prev.seeders || 0)) byHash.set(t.nzbHash, t);
  }
  return [...byHash.values()];
}

async function runTasks(sources, ctx, progress) {
  const tasks = sources.flatMap((s) => s.tasks(ctx).map((t) => ({ ...t, sourceId: s.id })));
  progress.pending = tasks.length;
  progress.pendingBySource = new Map();
  progress.rowsBySource = new Map();
  progress.failedBySource = new Map();
  for (const t of tasks) {
    progress.pendingBySource.set(t.sourceId, (progress.pendingBySource.get(t.sourceId) || 0) + 1);
  }
  return (await Promise.all(tasks.map(async (t) => {
    let failed = false;
    const rows = await settle(t.label, async () => {
      try {
        return await t.run();
      } catch (err) {
        failed = true;
        throw err;
      }
    }, t.sourceId);
    progress.pending--;
    progress.pendingBySource.set(t.sourceId, Math.max(0, (progress.pendingBySource.get(t.sourceId) || 1) - 1));
    if (failed) {
      progress.failedBySource.set(t.sourceId, (progress.failedBySource.get(t.sourceId) || 0) + 1);
    }
    if (Array.isArray(rows)) {
      progress.rows.push(rows);
      if (rows.length) {
        const bucket = progress.rowsBySource.get(t.sourceId) || [];
        bucket.push(...rows);
        progress.rowsBySource.set(t.sourceId, bucket);
      }
    }
    return rows;
  }))).flat();
}

async function within(work, ms) {
  let timer;
  try {
    return await Promise.race([work, new Promise(resolve => {
      timer = setTimeout(() => resolve(TIMED_OUT), Math.max(0, ms));
      timer.unref?.();
    })]);
  } finally {
    clearTimeout(timer);
  }
}
const TIMED_OUT = Symbol('timeout');
const inFlight = new Map(); // stremId -> live scrape promise (one per id at a time)
const PRIVATE_USENET_MAX = 2000;
const privateUsenetCache = new Map(); // acctScopeKey -> { usenet, at, exp }
const PRIVATE_LIBRARY_MAX = 2000;
const PRIVATE_LIBRARY_TTL_MS = 5 * 60_000;
const privateLibraryCache = new Map(); // acctScopeKey -> { torrents, usenet, at, exp }
const PRIVATE_ADDON_MAX = 2000;
const PRIVATE_ADDON_TTL_MS = 5 * 60_000;
const PRIVATE_ADDON_EMPTY_TTL_MS = 2 * 60_000;
const privateAddonCache = new Map(); // acctAddonScopeKey -> { torrents, direct, empty, at, exp }

export function clearPrivateUsenetCache() {
  privateUsenetCache.clear();
}

export function clearPrivateLibraryCache() {
  privateLibraryCache.clear();
}

export function clearPrivateAddonCache() {
  privateAddonCache.clear();
}

function privateUsenetKey(type, id, user) {
  if (!user?.provider || !user?.key || !user?.usenetEnabled) return null;
  const acct = accountTag(user.provider, user.key);
  const epSig = crypto.createHash('sha256')
    .update(JSON.stringify(newznabEndpoints(user.userNewznab || []).map((e) => e.url).sort()))
    .digest('hex')
    .slice(0, 16);
  return `${acct}:${epSig}:${type}:${id}`;
}

function privateLibraryKey(type, id, user) {
  if (user?.provider !== 'torbox' || !user?.key) return null;
  const acct = accountTag(user.provider, user.key);
  return `${acct}:${user.usenetEnabled ? 'u1' : 'u0'}:${type}:${id}`;
}

function privateAddonKey(type, id, user) {
  if (!user?.provider || !user?.key || !user?.addons?.length) return null;
  const acct = accountTag(user.provider, user.key);
  const addonSig = crypto.createHash('sha256')
    .update(JSON.stringify([...user.addons].sort()) + ':' + (user.includeAioInstant ? '1' : '0'))
    .digest('hex')
    .slice(0, 16);
  return `${acct}:${addonSig}:${type}:${id}`;
}

/**
 * Collect torrents for a Stremio id.
 * movie:  tt1234567
 * series: tt1234567:1:2
 *
 * With a database: public results are saved per id. A snapshot younger than
 * freshMs answers without scraping. An older snapshot answers if the live
 * scrape takes longer than budgetMs; the scrape then finishes in the
 * background and refreshes the snapshot. Per-user sources (TorBox Search)
 * always run live and are never saved.
 */
export async function findTorrents(type, id, { sources = SOURCES, user = null, db = null, budgetMs = 1500, freshMs = 20 * 60_000, force = false, requireMetadata = false, previewMs = 0 } = {}) {
  const started = Date.now();
  if (!validContentId(type, id)) return { meta: null, torrents: [] };
  const [imdbId] = id.split(':');
  const meta = await getMeta(type, imdbId, db);
  if (requireMetadata && !meta?.name) {
    inc('match.metadata_unavailable');
    return { meta, torrents: [] };
  }
  if (type === 'series' && !episodeAvailable(meta, id)) {
    inc('match.unavailable_episode');
    return { meta, torrents: [] };
  }
  const ctx = buildContext(type, id, meta, user);
  const publicSources = sources.filter((s) => !s.perUser);
  const userSources = sources.filter((s) => s.perUser);
  const isLibraryMode = torboxSearchMode() !== 'global';
  // Private rows belong only to this request. A shared job has public inputs only.
  const otherRows = { rows: [], pending: 0, pendingBySource: new Map(), rowsBySource: new Map(), failedBySource: new Map() };
  const libRows = { rows: [], pending: 0, pendingBySource: new Map(), rowsBySource: new Map(), failedBySource: new Map() };
  const pKey = !force && userSources.includes(newznab) ? privateUsenetKey(type, id, user) : null;
  let cachedPrivate = pKey ? privateUsenetCache.get(pKey) : null;
  if (cachedPrivate && cachedPrivate.exp <= Date.now()) {
    privateUsenetCache.delete(pKey);
    cachedPrivate = null;
  }
  const hasWarmPrivateUsenet = Boolean(cachedPrivate?.usenet?.length);
  const lKey = userSources.includes(torboxSearch) ? privateLibraryKey(type, id, user) : null;
  if (force && lKey) privateLibraryCache.delete(lKey);
  let cachedLibrary = !force && lKey && isLibraryMode ? privateLibraryCache.get(lKey) : null;
  if (cachedLibrary && cachedLibrary.exp <= Date.now()) {
    privateLibraryCache.delete(lKey);
    cachedLibrary = null;
  }
  const hasWarmPrivateLibrary = Boolean(cachedLibrary && (cachedLibrary.torrents.length || cachedLibrary.usenet.length));
  const cachedLibRows = hasWarmPrivateLibrary ? [...cachedLibrary.torrents, ...cachedLibrary.usenet] : [];
  const aKey = userSources.includes(addons) ? privateAddonKey(type, id, user) : null;
  if (force && aKey) privateAddonCache.delete(aKey);
  let cachedAddon = !force && aKey ? privateAddonCache.get(aKey) : null;
  if (cachedAddon && cachedAddon.exp <= Date.now()) {
    privateAddonCache.delete(aKey);
    cachedAddon = null;
  }
  const hasWarmPrivateAddon = Boolean(cachedAddon);
  const hasWarmPrivateAddonItems = Boolean(cachedAddon && (cachedAddon.torrents.length || cachedAddon.direct.length));
  const cachedAddonRows = hasWarmPrivateAddon ? [...cachedAddon.torrents, ...cachedAddon.direct] : [];

  const runLibrarySeparate = isLibraryMode && userSources.includes(torboxSearch);
  const libSources = runLibrarySeparate && !hasWarmPrivateLibrary ? [torboxSearch] : [];
  const otherUserSources = userSources.filter((s) => !(runLibrarySeparate && s === torboxSearch) && !(hasWarmPrivateAddon && s === addons));

  const otherUserPromise = runTasks(otherUserSources, ctx, otherRows).then((mine) => {
    if (pKey) {
      const mergedUsenet = mergeUsenet(mine.filter((t) => t.kind === 'usenet' && t.source !== 'TorBox Library'), ctx);
      if (mergedUsenet.length > 0) {
        if (privateUsenetCache.size >= PRIVATE_USENET_MAX && !privateUsenetCache.has(pKey)) {
          privateUsenetCache.delete(privateUsenetCache.keys().next().value);
        }
        const now = Date.now();
        privateUsenetCache.set(pKey, {
          usenet: mergedUsenet,
          at: now,
          exp: now + Math.min(freshMs, 10 * 60_000),
        });
      } else {
        privateUsenetCache.delete(pKey);
      }
    }
    if (aKey && !hasWarmPrivateAddon && (otherRows.failedBySource.get('addons') || 0) === 0) {
      const addonRows = otherRows.rowsBySource.get('addons') || [];
      const addonTorrents = mergeResults(addonRows.filter((t) => !t.directUrl && t.kind !== 'usenet'), ctx);
      const addonDirect = user?.includeAioInstant ? addonRows.filter((t) => t.directUrl && t.source === 'AIOStreams') : [];
      const empty = addonTorrents.length === 0 && addonDirect.length === 0;
      if (privateAddonCache.size >= PRIVATE_ADDON_MAX && !privateAddonCache.has(aKey)) {
        privateAddonCache.delete(privateAddonCache.keys().next().value);
      }
      const now = Date.now();
      privateAddonCache.set(aKey, {
        torrents: addonTorrents,
        direct: addonDirect,
        empty,
        at: now,
        exp: now + Math.min(freshMs, empty ? PRIVATE_ADDON_EMPTY_TTL_MS : PRIVATE_ADDON_TTL_MS),
      });
    }
    return mine;
  });

  const libraryPromise = libSources.length
    ? runTasks(libSources, ctx, libRows).then((mine) => {
        if (lKey && !hasWarmPrivateLibrary && isLibraryMode) {
          const libOnly = mine.filter((t) => t.source === 'TorBox Library');
          const libTorrents = mergeResults(libOnly.filter((t) => t.kind !== 'usenet'), ctx);
          const libUsenet = mergeUsenet(libOnly.filter((t) => t.kind === 'usenet'), ctx);
          if (libTorrents.length || libUsenet.length) {
            if (privateLibraryCache.size >= PRIVATE_LIBRARY_MAX && !privateLibraryCache.has(lKey)) {
              privateLibraryCache.delete(privateLibraryCache.keys().next().value);
            }
            const now = Date.now();
            privateLibraryCache.set(lKey, {
              torrents: libTorrents,
              usenet: libUsenet,
              at: now,
              exp: now + Math.min(freshMs, PRIVATE_LIBRARY_TTL_MS),
            });
          }
        }
        return mine;
      })
    : Promise.resolve([]);

  const record = db?.scrapes.get(id);
  const snapshot = db ? mergeResults(db.torrents.listForStremId(id, { maxAgeMs: 7 * 24 * 3600_000 }), ctx) : [];
  const freshPublic = !force && record?.found > 0 && snapshot.length > 0 && record.scrapedAt && Date.now() - record.scrapedAt < freshMs;
  const publicEmptyFresh = !force && record?.found === 0 && snapshot.length === 0 && record.scrapedAt && Date.now() - record.scrapedAt < Math.min(freshMs, 5 * 60_000);
  const fresh = freshPublic || ((hasWarmPrivateUsenet || hasWarmPrivateLibrary || hasWarmPrivateAddonItems) && publicEmptyFresh);
  const mode = fresh ? 'warm' : snapshot.length ? 'stale' : 'cold';
  inc('discovery.' + mode);
  let joinedInFlight = false;
  let publicPromise;
  let publicRows = { rows: [], pending: 0, pendingBySource: new Map() };
  if (freshPublic) {
    db.scrapes.hit(id);
    publicPromise = Promise.resolve(snapshot);
  } else if ((hasWarmPrivateUsenet || hasWarmPrivateLibrary || hasWarmPrivateAddonItems) && publicEmptyFresh) {
    db.scrapes.hit(id);
    publicPromise = Promise.resolve([]);
  } else if (!db) {
    publicPromise = runTasks(publicSources, { ...ctx, user: null }, publicRows);
  } else {
    let job = inFlight.get(id);
    if (job) {
      joinedInFlight = true;
    } else {
      const publicCtx = { ...ctx, user: null };
      const complete = runTasks(publicSources, publicCtx, publicRows)
        .then(all => {
          const merged = mergeResults(all, publicCtx);
          try {
            db.torrents.saveForStremId(id, merged);
            db.scrapes.record(id, merged.length);
          } catch (err) {
            log.warn('[db] save failed', err.message);
          }
          return merged;
        })
        .finally(() => inFlight.delete(id));
      job = { complete, publicRows };
      inFlight.set(id, job);
    }
    publicRows = job.publicRows;
    publicPromise = snapshot.length && !force ? within(job.complete, budgetMs) : job.complete;
  }
  if (!fresh) {
    if (joinedInFlight) {
      inc('discovery.inflight');
      if (mode === 'cold') inc('discovery.cold_inflight');
      else if (mode === 'stale') inc('discovery.stale_inflight');
    } else if (mode === 'cold') {
      inc('discovery.cold_fresh');
    } else if (mode === 'stale') {
      inc('discovery.stale_refresh');
    }
  }
  const combine = (pub, mine, usePrivateFallback = false) => {
    const usenet = mergeUsenet([
      ...mine.filter((t) => t.kind === 'usenet'),
      ...(usePrivateFallback && hasWarmPrivateUsenet ? cachedPrivate.usenet : []),
    ], ctx);
    const mineTorrents = mine.filter((t) => t.kind !== 'usenet');
    return {
      ...(user?.includeAioInstant ? { direct: mineTorrents.filter(t => t.directUrl && t.source === 'AIOStreams') } : {}),
      ...(usenet.length ? { usenet } : {}),
      meta, mode, joinedInFlight, torrents: mergeResults([...(pub === TIMED_OUT || !pub.length ? snapshot : pub), ...mineTorrents], ctx),
    };
  };
  // The shared public job still owns persistence. A deadline must never
  // replace the database with a partial list or abandon private results.
  const boundedPublic = async () => {
    if (mode !== 'cold' || !db || force || !previewMs || user?.provider !== 'torbox') return publicPromise;
    const value = await within(publicPromise, Math.max(650, 1450 - (Date.now() - started)));
    if (value !== TIMED_OUT) return value;
    inc('discovery.public_deadline');
    return TIMED_OUT;
  };
  const complete = Promise.all([boundedPublic(), otherUserPromise]).then(async ([pub, otherMine]) => {
    const basePub = pub === TIMED_OUT ? [...snapshot, ...publicRows.rows.flat()] : pub;
    const baseCombined = combine(basePub, [...otherMine, ...cachedLibRows, ...cachedAddonRows]);
    const baseAll = [...baseCombined.torrents, ...(baseCombined.usenet || []), ...(baseCombined.direct || [])];
    const hasBaseCandidates = baseAll.length > 0;
    const preferred = user?.preferredLang?.[0];
    const missingPreferred = Boolean(user?.langFirst && preferred && !baseAll.some((t) => parseLanguages(t.title).includes(preferred)));
    const needsExtraColdBudget = !hasBaseCandidates || missingPreferred || Boolean(user?.hasCustomSort);
    let libMine;
    let libTimedOut = false;
    let libBudget = 0;
    if (!db || force || !previewMs || user?.provider !== 'torbox' || !isLibraryMode || hasWarmPrivateLibrary) {
      libMine = await libraryPromise;
    } else {
      libBudget = mode === 'cold' ? (needsExtraColdBudget ? 1820 : 1450) : 1850;
      const val = await within(libraryPromise, Math.max(0, libBudget - (Date.now() - started)));
      if (val === TIMED_OUT) {
        inc('discovery.library_deadline');
        libTimedOut = true;
        libMine = libRows.rows.flat();
      } else {
        libMine = val;
      }
    }
    const timedOut = pub === TIMED_OUT || libTimedOut;
    const partialReason = pub === TIMED_OUT ? 'public_deadline' : libTimedOut ? 'library_deadline' : null;
    const mine = [...otherMine, ...libMine, ...cachedLibRows, ...cachedAddonRows];
    const waitForLibrary = libTimedOut && mode === 'cold' && libBudget < 1850
      ? async (maxTotalMs = 1850) => {
          const rem = Math.max(0, maxTotalMs - (Date.now() - started));
          if (rem <= 0) return null;
          const val = await within(libraryPromise, rem);
          if (val === TIMED_OUT) return null;
          const mergedMine = [...otherMine, ...val, ...cachedLibRows, ...cachedAddonRows];
          return pub === TIMED_OUT
            ? { ...combine([...snapshot, ...publicRows.rows.flat()], mergedMine), partial: true, partialReason: 'public_deadline' }
            : combine(pub, mergedMine);
        }
      : null;
    const out = timedOut
      ? { ...combine([...snapshot, ...publicRows.rows.flat()], mine), partial: true, partialReason }
      : combine(pub, mine);
    return waitForLibrary ? { ...out, waitForLibrary } : out;
  });
  const waitWarmWithBoundedLib = async () => {
    const [pub, otherMine] = await Promise.all([boundedPublic(), otherUserPromise]);
    let libMine;
    let libTimedOut = false;
    if (!runLibrarySeparate || hasWarmPrivateLibrary) {
      libMine = await libraryPromise;
    } else {
      const val = await within(libraryPromise, Math.max(0, 435 - (Date.now() - started)));
      if (val === TIMED_OUT) {
        inc('discovery.library_deadline');
        libTimedOut = true;
        libMine = libRows.rows.flat();
      } else {
        libMine = val;
      }
    }
    const timedOut = pub === TIMED_OUT || libTimedOut;
    const partialReason = pub === TIMED_OUT ? 'public_deadline' : libTimedOut ? 'library_deadline' : null;
    const mine = [...otherMine, ...libMine, ...cachedLibRows, ...cachedAddonRows];
    return timedOut
      ? { ...combine([...snapshot, ...publicRows.rows.flat()], mine), partial: true, partialReason }
      : combine(pub, mine);
  };
  if (!force && previewMs > 0) {
    const pendingOf = (srcId) => (otherRows.pendingBySource?.get(srcId) || 0) + (libRows.pendingBySource?.get(srcId) || 0);
    const privatePending = () => otherRows.pending + libRows.pending;
    const privateCollected = () => [...otherRows.rows.flat(), ...libRows.rows.flat(), ...cachedLibRows, ...cachedAddonRows];
    const canFastLibrary = (fresh || hasWarmPrivateUsenet) && user?.provider === 'torbox' &&
      isLibraryMode &&
      userSources.every(s => s === torboxSearch || s === addons || s === newznab);
    let first;
    if (fresh || hasWarmPrivateUsenet) {
      const initialDelay = Math.min(250, previewMs);
      first = await within(complete, initialDelay - (Date.now() - started));
    } else {
      first = await within(complete, previewMs - (Date.now() - started));
    }
    if (first !== TIMED_OUT) return first;
    const early = combine([...snapshot, ...publicRows.rows.flat()], privateCollected(), hasWarmPrivateUsenet);
    const earlyCount = early.torrents.length + (early.usenet?.length || 0);
    const privateUsenetWarm = Boolean(hasWarmPrivateUsenet && early.usenet?.length);
    const libraryOnly = canFastLibrary && pendingOf('newznab') === 0 && pendingOf('addons') === 0;
    if ((libraryOnly || privateUsenetWarm) && earlyCount) {
      const hasPendingAddons = pendingOf('addons') > 0;
      return {
        ...early,
        complete,
        libraryOnly,
        privateUsenetWarm,
        pendingAddons: hasPendingAddons,
        waitForTail: async () => {
          if (hasPendingAddons) return fresh ? waitWarmWithBoundedLib() : complete;
          if (privateUsenetWarm && !fresh) return null;
          if (libraryOnly && fresh) {
            const final = await within(complete, Math.max(0, 435 - (Date.now() - started)));
            return final === TIMED_OUT ? null : final;
          }
          return complete;
        },
      };
    }
    const publicOnly = mode === 'cold' && privatePending() === 0 && publicRows.pending > 0;
    if (earlyCount >= 3 || ((fresh || publicOnly) && earlyCount > 0)) {
      const onlyLibraryUserPending = user?.provider === 'torbox' &&
        isLibraryMode && pendingOf('newznab') === 0 && pendingOf('addons') === 0;
      const publicTailOnly = !fresh && (privatePending() === 0 || onlyLibraryUserPending) && publicRows.pending > 0;
      const waitForTail = async () => {
        if (fresh) return waitWarmWithBoundedLib();
        if (!publicTailOnly) return complete;
        const coldTailLimit = user?.hasCustomSort ? 1820 : 1450;
        const final = await within(complete, Math.max(150, coldTailLimit - (Date.now() - started)));
        return final === TIMED_OUT ? null : final;
      };
      return { ...early, complete, waitForTail, publicOnly, pendingAddons: pendingOf('addons') > 0 };
    }
  }
  return complete;
}
