// Source registry. A source plugin is { id, byImdb?, tasks(ctx) -> [{ label, run }] }.
// Every task's run() resolves to torrents shaped { infoHash, title, size, seeders, source }.
// A new source is one file in this folder plus one line in SOURCES.

import { matchesEpisode } from '../parse.js';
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
import torboxSearch from './torbox-search.js';
import addons from './addons.js';
import torznab from './torznab.js';

export { getMeta };

export const SOURCES = [torrentio, zilean, yts, eztv, tpb, solidtorrents, knaben, torrentscsv, torznab, torboxSearch, addons];

/** Everything a source needs to build its queries for one Stremio id. */
export function buildContext(type, id, meta, user = null) {
  const [imdbId, season, episode] = id.split(':');
  const name = meta?.name || '';
  const year = meta?.year ? String(meta.year).slice(0, 4) : '';
  const variants = name ? titleVariants(name) : [];
  const ctx = { type, id, imdbId, season, episode, meta, name, year, variants, movieQueries: [], user };
  if (type === 'movie') {
    ctx.movieQueries = variants.map((v) => (year ? `${v} ${year}` : v));
  } else {
    const s = String(season).padStart(2, '0');
    const e = String(episode).padStart(2, '0');
    ctx.episodeQuery = `${name} S${s}E${e}`;
    ctx.seasonQuery = `${name} S${s}`;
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
    if (ctx.name && !matchesTitle(t.title, metadata, ctx.type)) {
      inc('match.rejected_title');
      continue;
    }
    if (ctx.type === 'series' && !matchesEpisode(t.title, ctx.season, ctx.episode)) {
      inc('match.rejected_episode');
      continue;
    }
    const prev = byHash.get(t.infoHash);
    if (!prev || t.seeders > prev.seeders) byHash.set(t.infoHash, t);
  }
  return [...byHash.values()];
}

async function runTasks(sources, ctx) {
  const tasks = sources.flatMap((s) => s.tasks(ctx).map((t) => ({ ...t, sourceId: s.id })));
  return (await Promise.all(tasks.map((t) => settle(t.label, t.run, t.sourceId)))).flat();
}

const timeout = (ms) => new Promise((r) => setTimeout(() => r(TIMED_OUT), ms).unref?.());
const TIMED_OUT = Symbol('timeout');
const inFlight = new Map(); // stremId -> live scrape promise (one per id at a time)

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
export async function findTorrents(type, id, { sources = SOURCES, user = null, db = null, budgetMs = 3000, freshMs = 20 * 60_000, force = false, requireMetadata = false } = {}) {
  if (!validContentId(type, id)) return { meta: null, torrents: [] };
  const [imdbId] = id.split(':');
  const meta = await getMeta(type, imdbId);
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
  const userPromise = userSources.length ? runTasks(userSources, ctx) : Promise.resolve([]);

  let publicResults;
  if (!db) {
    publicResults = await runTasks(publicSources, ctx);
  } else {
    const log_ = db.scrapes.get(id);
    const snapshot = mergeResults(db.torrents.listForStremId(id, { maxAgeMs: 7 * 24 * 3600_000 }), ctx);
    // An empty scrape is never "fresh": a source outage must not hide links for 20 minutes.
    const fresh = !force && log_ && log_.found > 0 && snapshot.length > 0 && log_.scrapedAt && Date.now() - log_.scrapedAt < freshMs;
    if (fresh) {
      db.scrapes.hit(id);
      publicResults = snapshot;
    } else {
      let live = inFlight.get(id);
      if (!live) {
        live = runTasks(publicSources, ctx)
          .then((all) => {
            const merged = mergeResults(all, ctx);
            try {
              db.torrents.saveForStremId(id, merged);
              db.scrapes.record(id, merged.length);
            } catch (err) {
              log.warn('[db] save failed', err.message);
            }
            return merged;
          })
          .finally(() => inFlight.delete(id));
        inFlight.set(id, live);
      }
      if (snapshot.length && !force) {
        const first = await Promise.race([live, timeout(budgetMs)]);
        // Timed out, or the live scrape came back empty (sources down): keep the last good list.
        publicResults = first === TIMED_OUT || !first.length ? snapshot : first;
      } else {
        publicResults = await live;
        if (!publicResults.length && snapshot.length) publicResults = snapshot;
      }
    }
  }
  const userResults = await userPromise;
  return { meta, torrents: mergeResults([...publicResults, ...userResults], ctx) };
}
