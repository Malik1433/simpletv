// Background refresh: re-scrape the most requested ids whose snapshot went
// stale, so popular titles answer instantly from the database. Public sources
// only; nothing per user is ever refreshed or stored here.
import { findTorrents, SOURCES } from './sources/index.js';
import { log } from './log.js';

function pause(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function refreshOnce(db, { staleMs = 6 * 3600_000, limit = 5, pauseMs = 0, sources = SOURCES.filter((s) => !s.perUser) } = {}) {
  const ids = db.scrapes.stalePopular({ staleMs, limit });
  let done = 0;
  for (let i = 0; i < ids.length; i++) {
    const { stremId } = ids[i];
    const type = stremId.includes(':') ? 'series' : 'movie';
    try {
      await findTorrents(type, stremId, { sources: sources.filter(s => !s.perUser), db, force: true, requireMetadata: true });
      done++;
    } catch (err) {
      log.warn('[refresh] failed', stremId, err.message);
    }
    if (pauseMs > 0 && i < ids.length - 1) await pause(pauseMs);
  }
  return done;
}

function pruneAuth(db, paymentRetentionDays = 180) {
  try {
    const sessionsRemoved = db?.sessions?.pruneExpired?.() || 0;
    const eventsRemoved = db?.paymentEvents?.pruneOlderThan?.(Date.now() - paymentRetentionDays * 86_400_000) || 0;
    if (sessionsRemoved + eventsRemoved > 0) {
      log.info(`[refresh] pruned ${sessionsRemoved} expired sessions, ${eventsRemoved} old payment events`);
    }
  } catch (err) {
    log.warn('[refresh] auth cleanup failed', err.message);
  }
}

export function startRefresher(db, { everyMs = 30 * 60_000, pauseMs = 4000, ...opts } = {}) {
  let running = false;
  pruneAuth(db);
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      pruneAuth(db);
      const n = await refreshOnce(db, { pauseMs, ...opts });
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
