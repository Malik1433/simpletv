// Source registry. A source plugin is { id, byImdb?, tasks(ctx) -> [{ label, run }] }.
// Every task's run() resolves to torrents shaped { infoHash, title, size, seeders, source }.
// A new source is one file in this folder plus one line in SOURCES.

import { matchesEpisode } from '../parse.js';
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

export { getMeta };

export const SOURCES = [torrentio, zilean, yts, eztv, tpb, solidtorrents, knaben, torrentscsv];

// Sources matched by IMDb id: their titles are trusted without a title/episode check.
const TRUSTED = new Set(['YTS', 'Torrentio', 'Zilean']);

/** Everything a source needs to build its queries for one Stremio id. */
export function buildContext(type, id, meta) {
  const [imdbId, season, episode] = id.split(':');
  const name = meta?.name || '';
  const year = meta?.year ? String(meta.year).slice(0, 4) : '';
  const variants = name ? titleVariants(name) : [];
  const ctx = { type, id, imdbId, season, episode, meta, name, year, variants, movieQueries: [] };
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

const JUNK_EXT = /\.(exe|msi|bat|cmd|scr|vbs|ps1|apk|dmg|iso|zip|rar|7z)\b/i;

/** Keep valid, on-topic torrents and merge duplicates (most seeders wins). */
export function mergeResults(all, ctx) {
  const byHash = new Map();
  for (const t of all) {
    if (!/^[a-f0-9]{40}$/.test(t.infoHash)) continue;
    if (JUNK_EXT.test(t.title)) continue;
    if (ctx.type === 'series' && t.source !== 'Torrentio' && t.source !== 'Zilean' && !matchesEpisode(t.title, ctx.season, ctx.episode)) continue;
    if (ctx.type === 'movie' && ctx.name && !looksLikeTitle(t.title, ctx.name, t.source)) continue;
    const prev = byHash.get(t.infoHash);
    if (!prev || t.seeders > prev.seeders) byHash.set(t.infoHash, t);
  }
  return [...byHash.values()];
}

/**
 * Collect torrents for a Stremio id.
 * movie:  tt1234567
 * series: tt1234567:1:2
 */
export async function findTorrents(type, id, { sources = SOURCES } = {}) {
  const [imdbId] = id.split(':');
  const meta = await getMeta(type, imdbId);
  const ctx = buildContext(type, id, meta);
  const tasks = sources.flatMap((s) => s.tasks(ctx).map((t) => ({ ...t, sourceId: s.id })));
  const all = (await Promise.all(tasks.map((t) => settle(t.label, t.run, t.sourceId)))).flat();
  return { meta, torrents: mergeResults(all, ctx) };
}
