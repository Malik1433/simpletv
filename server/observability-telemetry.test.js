import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

process.env.DB_PATH = ':memory:';
process.env.NODE_ENV = 'test';

import { quiet } from './test/fetch-mock.js';
import { app } from './index.js';
import { getDb } from './db.js';
import { encodeConfig, normalizeConfig } from './config.js';
import { getStreams } from './addon.js';
import { inc, resetMetrics, snapshot } from './metrics.js';
import { registerNzb } from './sources/newznab.js';
import { createHostGuard, resetHostGuards, settle } from './sources/util.js';
import { _setTrackReader, knownTracks } from './track-probe.js';
import { accountTag } from './account-tag.js';
import { clearPrivateAddonCache, clearPrivateLibraryCache, clearPrivateUsenetCache } from './sources/index.js';
import { readTracks } from './tracks.js';

const NATIVE_FETCH = globalThis.fetch;
const makeHash = (n) => Number(n).toString(16).padStart(40, '0');
const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
const jsonResp = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function handleUnusedPublic(u) {
  const h = new URL(u).hostname;
  if (['torrentio.strem.fun', 'comet.elfhosted.com', 'torrentsdb.com', 'addon.peerflix.mov'].includes(h)) return jsonResp({ streams: [] });
  if (['movies-api.accel.li', 'yts.lt', 'yts.mx'].includes(h)) return jsonResp({ status: 'ok', data: { movies: [] } });
  if (h === 'eztvx.to') return jsonResp({ torrents: [] });
  if (h === 'apibay.org') return jsonResp([]);
  if (h === 'solidtorrents.to') return jsonResp({ results: [] });
  if (h === 'api.knaben.org') return jsonResp({ hits: [] });
  if (h === 'torrents-csv.com') return jsonResp({ torrents: [] });
  if (h === 'therarbg.to') return jsonResp({ results: [] });
  if (['nyaa.si', 'www.torrentdownloads.pro', 'www.limetorrents.fun'].includes(h)) {
    return new Response('<?xml version="1.0"?><rss version="2.0"><channel></channel></rss>', { status: 200, headers: { 'content-type': 'application/xml' } });
  }
  if (h === 'bitsearch.eu') return new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } });
  if (h === 'zileanfortheweebs.midnightignite.me') return jsonResp([]);
  if (h === 'stremthru.13377001.xyz') return jsonResp({ data: {} });
  if (['v3.sg.media-imdb.com', 'api.tvmaze.com', 'query.wikidata.org'].includes(h)) return jsonResp({});
  return null;
}

function setup(t) {
  quiet(t);
  resetMetrics();
  resetHostGuards();
  clearPrivateAddonCache();
  clearPrivateLibraryCache();
  clearPrivateUsenetCache();
  const prevFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = prevFetch;
    _setTrackReader();
  });
}

test('usenet and torrent resolves record exact once-per-request latency across hits, misses, errors, timeouts, and invalid files', async (t) => {
  setup(t);
  const db = getDb();
  const id = 'tt9950001';
  db.titles.put(`movie:${id}`, { name: 'TelemetryFilm', year: 2025 });

  const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'syn-obs-resolve', disableUncached: true });
  const tok = encodeConfig(cfg);

  const nzbOk1Url = 'https://nzb-obs.invalid/get/ok1.nzb';
  const nzbOk1 = registerNzb(nzbOk1Url, 'TelemetryFilm.2025.1080p.mkv', md5(nzbOk1Url), { byImdb: true });
  const nzbOk2Url = 'https://nzb-obs.invalid/get/ok2.nzb';
  const nzbOk2 = registerNzb(nzbOk2Url, 'TelemetryFilm.2025.2160p.mkv', md5(nzbOk2Url), { byImdb: true });
  const nzbErrUrl = 'https://nzb-obs.invalid/get/err.nzb';
  const nzbErr = registerNzb(nzbErrUrl, 'TelemetryFilm.2025.720p.mkv', md5(nzbErrUrl), { byImdb: true });
  const nzbNoVidUrl = 'https://nzb-obs.invalid/get/novid.nzb';
  const nzbNoVid = registerNzb(nzbNoVidUrl, 'TelemetryFilm.2025.Sample.mkv', md5(nzbNoVidUrl), { byImdb: true });

  const torOk = makeHash(5001);
  const torNoVid = makeHash(5002);
  const torTimeout = makeHash(5003);
  const torNotReady = makeHash(5004);

  globalThis.fetch = async (input, init) => {
    const u = String(input);
    const p = new URL(u);
    if (p.hostname === 'api.torbox.app') {
      if (p.pathname === '/v1/api/usenet/mylist') {
        return jsonResp({
          success: true,
          data: [
            { id: 1, hash: nzbOk1, name: 'TelemetryFilm.2025.1080p.mkv', download_finished: true, files: [{ id: 11, name: 'TelemetryFilm.2025.1080p.mkv', size: 1e9 }] },
            { id: 2, hash: nzbOk2, name: 'TelemetryFilm.2025.2160p.mkv', download_finished: true, files: [{ id: 12, name: 'TelemetryFilm.2025.2160p.mkv', size: 2e9 }] },
            { id: 3, hash: nzbErr, name: 'TelemetryFilm.2025.720p.mkv', download_finished: true, files: [{ id: 13, name: 'TelemetryFilm.2025.720p.mkv', size: 5e8 }] },
            { id: 4, hash: nzbNoVid, name: 'TelemetryFilm.2025.Sample.mkv', download_finished: true, files: [{ id: 14, name: 'readme.txt', size: 100 }] },
          ],
        });
      }
      if (p.pathname === '/v1/api/usenet/requestdl') {
        const uid = p.searchParams.get('usenet_id');
        if (uid === '3') throw new DOMException('timeout', 'AbortError');
        return jsonResp({ success: true, data: `https://edge.tb-cdn.io/file/${uid}.mkv` });
      }
      if (p.pathname === '/v1/api/torrents/mylist') {
        return jsonResp({
          success: true,
          data: [
            { id: 101, hash: torOk, name: 'TelemetryFilm.2025.1080p.mkv', download_finished: true, files: [{ id: 21, name: 'TelemetryFilm.2025.1080p.mkv', size: 1e9 }] },
            { id: 102, hash: torNoVid, name: 'TelemetryFilm.2025.NoVid', download_finished: true, files: [{ id: 22, name: 'notes.nfo', size: 50 }] },
            { id: 103, hash: torTimeout, name: 'TelemetryFilm.2025.Timeout.mkv', download_finished: true, files: [{ id: 23, name: 'TelemetryFilm.2025.Timeout.mkv', size: 1e9 }] },
            { id: 104, hash: torNotReady, name: 'TelemetryFilm.2025.NotReady.mkv', download_finished: false, files: [] },
          ],
        });
      }
      if (p.pathname === '/v1/api/torrents/myitem') {
        return jsonResp({ success: true, data: { id: 104, hash: torNotReady, download_finished: false, files: [] } });
      }
      if (p.pathname === '/v1/api/torrents/requestdl') {
        const tid = p.searchParams.get('torrent_id');
        if (tid === '103') throw new DOMException('timeout', 'AbortError');
        return jsonResp({ success: true, data: `https://edge.tb-cdn.io/torrent/${tid}.mkv` });
      }
    }
    return jsonResp({ error: `unexpected ${u}` }, 500);
  };

  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path) => NATIVE_FETCH(`${base}${path}`, { redirect: 'manual' });

  // 5 Usenet requests: ok1 (miss), ok1 (hit), ok2 (miss), err (timeout), novid (422)
  assert.equal((await call(`/playback/${tok}/${nzbOk1}?id=${id}`)).status, 302);
  assert.equal((await call(`/playback/${tok}/${nzbOk1}?id=${id}`)).status, 302);
  assert.equal((await call(`/usenet/${tok}/${nzbOk2}?id=${id}`)).status, 302);
  assert.equal((await call(`/playback/${tok}/${nzbErr}?id=${id}`)).status, 502);
  assert.equal((await call(`/playback/${tok}/${nzbNoVid}?id=${id}`)).status, 422);

  // 5 Torrent requests: ok (miss), ok (hit), novid (422), timeout (502), not_ready (503)
  assert.equal((await call(`/playback/${tok}/${torOk}?id=${id}`)).status, 302);
  assert.equal((await call(`/playback/${tok}/${torOk}?id=${id}`)).status, 302);
  assert.equal((await call(`/playback/${tok}/${torNoVid}?id=${id}`)).status, 422);
  assert.equal((await call(`/playback/${tok}/${torTimeout}?id=${id}`)).status, 502);
  assert.equal((await call(`/playback/${tok}/${torNotReady}?id=${id}`)).status, 503);

  const m = snapshot();
  assert.equal(m.counters['resolve.requests'], 10);
  assert.equal(m.counters['resolve.usenet.requests'], 5);
  assert.equal(m.counters['resolve.torrent.requests'], 5);
  assert.equal(m.counters['resolve.usenet.ok'], 3);
  assert.equal(m.counters['resolve.torrent.ok'], 2);
  assert.equal(m.counters['resolve.ok'], 5);
  assert.equal(m.counters['resolve.cache_hit'], 2);

  assert.equal(m.latencyMs.resolve.count, 10, 'every counted resolve must record latency once');
  assert.equal(m.latencyMs['resolve.usenet'].count, 5, 'usenet resolves must record latency once each');
  assert.equal(m.latencyMs['resolve.torrent'].count, 5, 'torrent resolves must record latency once each');
  assert.equal(m.latencyMs['resolve.cache_hit'].count, 2, 'cache hits must record resolve.cache_hit latency');
  assert.equal(m.latencyMs['resolve.cache_miss'].count, 8, 'cache misses (incl. errors) must record resolve.cache_miss latency');
  assert.equal(m.latencyMs['resolve.usenet'].count + m.latencyMs['resolve.torrent'].count, m.latencyMs.resolve.count);
  assert.equal(m.latencyMs['resolve.cache_hit'].count + m.latencyMs['resolve.cache_miss'].count, m.latencyMs.resolve.count);
});

test('discovery telemetry distinguishes cold_fresh, cold_inflight, warm, and stale_refresh while preserving historical counters', async (t) => {
  setup(t);
  const db = getDb();
  const coldId = 'tt9950101';
  const staleId = 'tt9950102';
  const coldItem = { infoHash: makeHash(5101), title: 'ObsCold.2025.1080p.WEB-DL.mkv\n👤 30 💾 2 GB' };
  const staleRow = { infoHash: makeHash(5102), title: 'ObsStale.2025.1080p.WEB-DL.mkv', size: 2e9, seeders: 25, source: 'Torrentio' };
  db.titles.put(`movie:${coldId}`, { name: 'ObsCold', year: 2025 });
  db.titles.put(`movie:${staleId}`, { name: 'ObsStale', year: 2025 });
  db.torrents.saveForStremId(staleId, [staleRow]);
  // Record stale timestamp (> 6h old)
  const oldAt = Date.now() - 12 * 3600_000;
  db.raw.prepare('INSERT OR REPLACE INTO scrape_log (strem_id, scraped_at, found, hits) VALUES (?, ?, ?, 0)').run(staleId, oldAt, 1);

  globalThis.fetch = async (input) => {
    const u = String(input);
    const p = new URL(u);
    if (p.hostname === 'torrentio.strem.fun') {
      await wait(350);
      return jsonResp({ streams: u.includes(coldId) ? [coldItem] : [{ infoHash: staleRow.infoHash, title: `${staleRow.title}\n👤 25 💾 2 GB` }] });
    }
    if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/downloads/search') return jsonResp({ success: true, data: [] });
    if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/torrents/checkcached') {
      const hs = p.searchParams.get('hash').split(',');
      const data = [];
      if (hs.includes(coldItem.infoHash)) data.push({ hash: coldItem.infoHash, files: [{ id: 1, name: 'ObsCold.2025.1080p.WEB-DL.mkv', size: 2e9 }] });
      if (hs.includes(staleRow.infoHash)) data.push({ hash: staleRow.infoHash, files: [{ id: 1, name: staleRow.title, size: 2e9 }] });
      return jsonResp({ data });
    }
    return handleUnusedPublic(u) || jsonResp({ error: `unexpected ${u}` }, 500);
  };

  const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'syn-obs-disc', disableUncached: true });
  // Fire 2 concurrent cold requests -> 1 cold_fresh + 1 cold_inflight
  await Promise.all([
    getStreams({ type: 'movie', id: coldId, cfg, baseUrl: 'https://test.invalid' }),
    (async () => { await wait(30); return getStreams({ type: 'movie', id: coldId, cfg, baseUrl: 'https://test.invalid' }); })(),
  ]);
  // Repeat after discovery finishes -> 1 warm
  await getStreams({ type: 'movie', id: coldId, cfg, baseUrl: 'https://test.invalid' });
  // Fire 1 stale refresh
  await getStreams({ type: 'movie', id: staleId, cfg, baseUrl: 'https://test.invalid' });

  const m = snapshot();
  assert.equal(m.counters['discovery.cold'], 2, 'historical discovery.cold preserved');
  assert.equal(m.counters['discovery.cold_fresh'], 1);
  assert.equal(m.counters['discovery.cold_inflight'], 1);
  assert.equal(m.counters['discovery.inflight'], 1);
  assert.equal(m.counters['discovery.warm'], 1);
  assert.equal(m.counters['discovery.stale'], 1);
  assert.equal(m.counters['discovery.stale_refresh'], 1);
  assert.equal(m.latencyMs['stream.cold_fresh'].count, 1);
  assert.equal(m.latencyMs['stream.cold_inflight'].count, 1);
  assert.equal(m.latencyMs['stream.inflight'].count, 1);
  assert.equal(m.latencyMs['stream.warm'].count, 1);
  assert.equal(m.latencyMs['stream.stale'].count, 1);
});

test('stream.partial matches x-simpletv-partial header exactly with non-overlapping reasons', async (t) => {
  setup(t);
  const db = getDb();
  const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'syn-obs-partial', disableUncached: true });
  const tok = encodeConfig(cfg);

  const ids = {
    early: 'tt9950201',
    pubDeadline: 'tt9950202',
    libDeadline: 'tt9950203',
    emptyDeadline: 'tt9950204',
  };
  for (const [k, id] of Object.entries(ids)) {
    db.titles.put(`movie:${id}`, { name: `Part${k}`, year: 2025 });
  }
  const earlyPub = [1, 2, 3].map((i) => ({ infoHash: makeHash(5200 + i), title: `Partearly.2025.2160p.G${i}.mkv`, size: 5e9, seeders: 30, source: 'Torrentio' }));
  db.torrents.saveForStremId(ids.early, earlyPub);
  db.scrapes.record(ids.early, 3);

  const libRow = { infoHash: makeHash(5211), title: 'PartlibDeadline.2025.2160p.G1.mkv', size: 5e9, seeders: 30, source: 'Torrentio' };
  const pubRow = { infoHash: makeHash(5212), title: 'PartpubDeadline.2025.1080p.G1.mkv', size: 3e9, seeders: 20, source: 'Torrentio' };

  globalThis.fetch = async (input) => {
    const u = String(input);
    const p = new URL(u);
    if (p.hostname === 'torrentio.strem.fun') {
      if (u.includes(ids.pubDeadline)) return jsonResp({ streams: [{ infoHash: pubRow.infoHash, title: `${pubRow.title}\n👤 20 💾 3 GB` }] });
      if (u.includes(ids.libDeadline)) return jsonResp({ streams: [{ infoHash: libRow.infoHash, title: `${libRow.title}\n👤 30 💾 5 GB` }] });
      return jsonResp({ streams: [] });
    }
    if (p.hostname === 'zileanfortheweebs.midnightignite.me') {
      if (u.includes(ids.pubDeadline) || u.includes(ids.emptyDeadline)) await wait(2100);
      return jsonResp([]);
    }
    if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/downloads/search') {
      const q = p.searchParams.get('query') || '';
      if (q.includes('Partearly')) await wait(600);
      if (q.includes('PartlibDeadline') || q.includes('PartemptyDeadline')) await wait(2100);
      return jsonResp({ success: true, data: [] });
    }
    if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/torrents/checkcached') {
      const hs = p.searchParams.get('hash').split(',');
      const all = [...earlyPub, libRow, pubRow];
      return jsonResp({ data: all.filter((r) => hs.includes(r.infoHash)).map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
    }
    return handleUnusedPublic(u) || jsonResp({ error: `unexpected ${u}` }, 500);
  };

  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const cfgDeadline = normalizeConfig({ provider: 'torbox', providerKey: 'syn-obs-partial', disableUncached: true, sortOrder: ['size'] });
  const tokDeadline = encodeConfig(cfgDeadline);
  let headerPartialCount = 0;
  const hit = async (id, token = tok) => {
    const res = await NATIVE_FETCH(`${base}/${token}/stream/movie/${id}.json`);
    if (res.headers.get('x-simpletv-partial') === '1') headerPartialCount++;
    return res.json();
  };

  await hit(ids.early);                     // early_preview
  await hit(ids.libDeadline, tokDeadline);  // library_deadline (links)
  await hit(ids.pubDeadline, tokDeadline);  // public_deadline (links)
  await hit(ids.emptyDeadline);             // partial_empty

  // Clean warm complete (no slow library, fresh DB)
  clearPrivateLibraryCache();
  globalThis.fetch = async (input) => {
    const u = String(input);
    const p = new URL(u);
    if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/downloads/search') return jsonResp({ success: true, data: [] });
    if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/torrents/checkcached') {
      const hs = p.searchParams.get('hash').split(',');
      return jsonResp({ data: earlyPub.filter((r) => hs.includes(r.infoHash)).map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
    }
    return handleUnusedPublic(u) || jsonResp({ error: `unexpected ${u}` }, 500);
  };
  await hit(ids.early); // clean warm non-partial

  const m = snapshot();
  const reasonSum =
    (m.counters['stream.partial_reason.early_preview'] || 0) +
    (m.counters['stream.partial_reason.public_deadline'] || 0) +
    (m.counters['stream.partial_reason.library_deadline'] || 0) +
    (m.counters['stream.partial_reason.partial_empty'] || 0);

  assert.equal(headerPartialCount, 4, 'expected 4 responses with x-simpletv-partial: 1');
  assert.equal(m.counters['stream.partial'], headerPartialCount, 'stream.partial must match x-simpletv-partial exactly');
  assert.equal(reasonSum, m.counters['stream.partial'], 'partial reasons must sum to stream.partial with zero double counting');
  assert.equal(m.counters['stream.partial_reason.early_preview'], 1);
  assert.equal(m.counters['stream.partial_reason.public_deadline'], 1);
  assert.equal(m.counters['stream.partial_reason.library_deadline'], 1);
  assert.equal(m.counters['stream.partial_reason.partial_empty'], 1);
});

test('playback resolve records all startup stage timings and background track verification never blocks redirect', async (t) => {
  setup(t);
  const db = getDb();
  const id = 'tt9950301';
  const hash = makeHash(5301);
  db.titles.put(`movie:${id}`, { name: 'StageFilm', year: 2025 });

  let polls = 0;
  let trackDone = false;
  _setTrackReader(async () => {
    await wait(800);
    trackDone = true;
    return Buffer.alloc(64);
  });

  globalThis.fetch = async (input) => {
    const u = String(input);
    const p = new URL(u);
    if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/torrents/mylist') {
      await wait(15);
      return jsonResp({ success: true, data: [] });
    }
    if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/torrents/createtorrent') {
      await wait(15);
      return jsonResp({ success: true, data: { torrent_id: 777 } });
    }
    if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/torrents/myitem') {
      polls++;
      if (polls === 1) return jsonResp({ success: true, data: { id: 777, hash, download_finished: false, files: [] } });
      return jsonResp({ success: true, data: { id: 777, hash, download_finished: true, files: [{ id: 88, name: 'StageFilm.2025.1080p.mkv', size: 2e9 }] } });
    }
    if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/torrents/requestdl') {
      await wait(15);
      return jsonResp({ success: true, data: 'https://edge.tb-cdn.io/stage/777.mkv' });
    }
    return jsonResp({ error: `unexpected ${u}` }, 500);
  };

  const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'syn-obs-stages', disableUncached: true, verifyTracks: true });
  const tok = encodeConfig(cfg);
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());

  const t0 = performance.now();
  const res = await NATIVE_FETCH(`http://127.0.0.1:${server.address().port}/playback/${tok}/${hash}?id=${id}`, { redirect: 'manual' });
  const elapsedMs = Math.round(performance.now() - t0);

  assert.equal(res.status, 302);
  assert.ok(elapsedMs < 650, `background 800ms track probe must not block 302 (got ${elapsedMs}ms)`);
  assert.equal(trackDone, false, 'redirect must return before slow background track probe finishes');

  const m = snapshot();
  assert.equal(m.latencyMs['resolve.stage.metadata'].count, 1);
  assert.equal(m.latencyMs['resolve.stage.torbox_mylist'].count, 1);
  assert.equal(m.latencyMs['resolve.stage.torbox_prepare'].count, 1);
  assert.equal(m.latencyMs['resolve.stage.torbox_poll'].count, 1);
  assert.equal(m.latencyMs['resolve.stage.torbox_poll_wait'].count, 1);
  assert.ok(m.latencyMs['resolve.stage.torbox_poll_wait'].max >= 250, 'accumulated poll wait must reflect 250ms retry sleep');
  assert.equal(m.latencyMs['resolve.stage.torbox_requestdl'].count, 1);
  assert.equal(m.counters['resolve.poll_attempts'], 2);
  assert.equal(m.latencyMs['resolve.torrent'].count, 1);
  assert.equal(m.latencyMs['resolve.cache_miss'].count, 1);

  await wait(900);
  assert.equal(trackDone, true, 'background track probe should finish after redirect');
  assert.equal(knownTracks(accountTag('torbox', 'syn-obs-stages'), hash, 88), undefined);
  assert.equal(readTracks(Buffer.alloc(64)), null);
});

test('source health distinguishes cooldown, insufficient_data, degraded, down, and recovered sources with timestamps', async (t) => {
  setup(t);
  let now = 10_000_000;
  t.mock.method(Date, 'now', () => now);
  const g = createHostGuard('obs-single-fail', { maxConcurrent: 1, minGapMs: 0, baseCooldownMs: 60_000, maxCooldownMs: 120_000, now: () => now });
  await settle('obs-single-fail', () => g.run(async () => { throw Object.assign(new Error('429'), { status: 429 }); }), 'obs-single-fail');

  inc('source.obs-degraded.ok', 6);
  inc('source.obs-degraded.fail', 4);
  inc('source.obs-down.ok', 1);
  inc('source.obs-down.fail', 9);

  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  // 1. Immediately after single transient failure: active cooldown (NOT down)
  let h = await NATIVE_FETCH(`${base}/health`).then((r) => r.json());
  let sf = h.sources['obs-single-fail'];
  assert.equal(sf.status, 'cooldown');
  assert.equal(sf.samples, 1);
  assert.equal(sf.insufficientData, true);
  assert.equal(sf.cooldown.active, true);
  assert.ok(sf.cooldown.remainingSec > 0);
  assert.ok(sf.lastFailureAt);
  assert.equal(sf.lastSuccessAt, null);
  assert.equal(h.sources['obs-degraded'].status, 'degraded');
  assert.equal(h.sources['obs-degraded'].insufficientData, false);
  assert.equal(h.sources['obs-down'].status, 'down');
  assert.equal(h.sources['obs-down'].insufficientData, false);

  // 2. After cooldown expires (still only 1 sample): insufficient_data (NOT down)
  now += 61_000;
  h = await NATIVE_FETCH(`${base}/health`).then((r) => r.json());
  sf = h.sources['obs-single-fail'];
  assert.equal(sf.status, 'insufficient_data');
  assert.equal(sf.cooldown.active, false);
  assert.equal(sf.cooldown.remainingSec, 0);
  assert.equal(sf.insufficientData, true);

  // 3. Recovery after 6 successes: status ok, strikes 0, lastSuccessAt >= lastFailureAt
  for (let i = 0; i < 6; i++) {
    now += 1000;
    await settle('obs-single-fail', () => g.run(async () => ['ok']), 'obs-single-fail');
  }
  h = await NATIVE_FETCH(`${base}/health`).then((r) => r.json());
  sf = h.sources['obs-single-fail'];
  assert.equal(sf.status, 'ok');
  assert.equal(sf.samples, 7);
  assert.equal(sf.insufficientData, false);
  assert.equal(sf.cooldown.strikes, 0);
  assert.ok(Date.parse(sf.lastSuccessAt) >= Date.parse(sf.lastFailureAt));
});
