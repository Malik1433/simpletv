// Stage: the same release often shows up under several info hashes (re-uploads,
// different trackers). Keep one per fingerprint: cached first, then most seeders.
import { norm } from '../sources/util.js';

const SIZE_BUCKET = 25 * 1024 ** 2; // 25 MB

export function fingerprint(t) {
  // A direct addon's audio claims and playback identity can differ from a
  // similarly named debrid file. Only collapse repeated identical direct URLs.
  if (t.directUrl) return 'direct:' + t.directUrl;
  const name = norm(String(t.displayTitle || t.title).replace(/\.(mkv|mp4|avi|ts|m2ts|webm)$/i, ''));
  const prefix = t.kind === 'usenet' ? 'nzb:' : '';
  return t.size ? `${prefix}${name}|${Math.round(t.size / SIZE_BUCKET)}` : `${prefix}${name}|${t.infoHash}`;
}

const cacheRank = (t) => (t.cached === true ? 0 : t.cached === null || t.cached === undefined ? 1 : 2);

export function dedupe(streams, mode = 'smart') {
  if (mode === 'none') return streams;
  const best = new Map();
  for (const t of streams) {
    const key = mode === 'hash'
      ? (t.directUrl ? 'direct:' + t.directUrl : t.kind === 'usenet' ? 'nzb:' + t.nzbHash : t.infoHash)
      : fingerprint(t);
    const prev = best.get(key);
    if (!prev || cacheRank(t) < cacheRank(prev) || (cacheRank(t) === cacheRank(prev) && (t.seeders || 0) > (prev.seeders || 0))) {
      best.set(key, t);
    }
  }
  const keep = new Set(best.values());
  return streams.filter((t) => keep.has(t));
}
