// Background refresh: re-scrape the most requested ids whose snapshot went
// stale, so popular titles answer instantly from the database. Public sources
// only; nothing per user is ever refreshed or stored here.
import { findTorrents, SOURCES } from './sources/index.js';
import { log } from './log.js';

export async function refreshOnce(db, { staleMs = 6 * 3600_000, limit = 10, sources = SOURCES.filter((s) => !s.perUser) } = {}) {
  const ids = db.scrapes.stalePopular({ staleMs, limit });
  let done = 0;
  for (const { stremId } of ids) {
    const type = stremId.includes(':') ? 'series' : 'movie';
    try {
      await findTorrents(type, stremId, { sources: sources.filter(s => !s.perUser), db, force: true, requireMetadata: true });
      done++;
    } catch (err) {
      log.warn('[refresh] failed', stremId, err.message);
    }
  }
  return done;
}

export function startRefresher(db, { everyMs = 30 * 60_000, ...opts } = {}) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const n = await refreshOnce(db, opts);
      if (n) log.info(`[refresh] refreshed ${n} popular ids`);
    } catch {
      log.warn('[refresh] index temporarily unavailable');
    } finally {
      running = false;
    }
  }, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
