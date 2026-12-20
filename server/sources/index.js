// Source registry. A source plugin is { id, byImdb?, tasks(ctx) -> [{ label, run }] }.
// Every task's run() resolves to torrents shaped { infoHash, title, size, seeders, source }.
// A new source is one file in this folder plus one line in SOURCES.

import { matchesEpisode, parseYears } from '../parse.js';
import { log } from '../log.js';
import { getMeta } from './meta.js';
import { settle, titleVariants, norm } from './util.js';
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

// Sources matched by IMDb id: their titles are trusted without a title/episode check.
const TRUSTED = new Set(['YTS', 'Torrentio', 'Zilean', 'TorBox']);
const trusted = (t) => TRUSTED.has(t.source) || t.byId === true;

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

function looksLikeTitle(release, name, source) {
  if (TRUSTED.has(source)) return true;
  const r = norm(release);
  return titleVariants(name).some((v) => {
    const words = norm(v).split(' ').filter((w) => w.length > 1 || /^\d+$/.test(w));
    if (!words.length) return true;
    const hit = words.filter((w) => r.includes(w)).length;
    return hit / words.length >= 0.75;
  });
}

/** A title-searched movie release that names a different year (remake, sequel, other film). */
function wrongYear(title, ctx) {
  const want = Number(ctx.year);
  if (!want) return false;
  const inName = new Set(parseYears(ctx.name));
  const years = parseYears(title).filter((y) => !inName.has(y));
  return years.length > 0 && !years.some((y) => Math.abs(y - want) <= 1);
}

const JUNK_EXT = /\.(exe|msi|bat|cmd|scr|vbs|ps1|apk|dmg|iso|zip|rar|7z)\b/i;

/** Keep valid, on-topic torrents and merge duplicates (most seeders wins). */
export function mergeResults(all, ctx) {
  const byHash = new Map();
  for (const t of all) {
    if (!/^[a-f0-9]{40}$/.test(t.infoHash)) continue;
    if (JUNK_EXT.test(t.title)) continue;
    if (ctx.type === 'series' && !trusted(t) && !matchesEpisode(t.title, ctx.season, ctx.episode)) continue;
    if (ctx.type === 'movie' && ctx.name && !trusted(t) && !looksLikeTitle(t.title, ctx.name, t.source)) continue;
    if (ctx.type === 'movie' && !trusted(t) && wrongYear(t.title, ctx)) continue;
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
export async function findTorrents(type, id, { sources = SOURCES, user = null, db = null, budgetMs = 3000, freshMs = 20 * 60_000, force = false } = {}) {
  const [imdbId] = id.split(':');
  const meta = await getMeta(type, imdbId);
  const ctx = buildContext(type, id, meta, user);
  const publicSources = sources.filter((s) => !s.perUser);
  const userSources = sources.filter((s) => s.perUser);
  const userPromise = userSources.length ? runTasks(userSources, ctx) : Promise.resolve([]);

  let publicResults;
  if (!db) {
    publicResults = await runTasks(publicSources, ctx);
  } else {
    const log_ = db.scrapes.get(id);
    const snapshot = db.torrents.listForStremId(id, { maxAgeMs: 7 * 24 * 3600_000 });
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
