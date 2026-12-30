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
import { inc, observe, resetMetrics, snapshot } from './metrics.js';
import newznab, { clearNewznabCache, registerNzb } from './sources/newznab.js';
import torboxSearch, { resetTorboxSearchState } from './sources/torbox-search.js';
import { adminSaveIndexers } from './billing.js';
import { _setLookup } from './ssrf.js';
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
  clearNewznabCache();
  resetTorboxSearchState();
  clearPrivateAddonCache();
  clearPrivateLibraryCache();
  clearPrivateUsenetCache();
  adminSaveIndexers({ newznab: [], torznab: [] });
  const prevFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = prevFetch;
    _setTrackReader();
    _setLookup();
    clearNewznabCache();
    resetTorboxSearchState();
    adminSaveIndexers({ newznab: [], torznab: [] });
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

test('discovery telemetry distinguishes cold_fresh, cold_inflight, warm, stale_refresh, and stale_inflight with independent latencies', async (t) => {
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
  // Fire 2 concurrent stale requests -> 1 stale_refresh + 1 stale_inflight
  await Promise.all([
    getStreams({ type: 'movie', id: staleId, cfg, baseUrl: 'https://test.invalid' }),
    (async () => { await wait(30); return getStreams({ type: 'movie', id: staleId, cfg, baseUrl: 'https://test.invalid' }); })(),
  ]);

  const m = snapshot();
  assert.equal(m.counters['discovery.cold'], 2, 'historical discovery.cold preserved');
  assert.equal(m.counters['discovery.cold_fresh'], 1);
  assert.equal(m.counters['discovery.cold_inflight'], 1);
  assert.equal(m.counters['discovery.warm'], 1);
  assert.equal(m.counters['discovery.stale'], 2);
  assert.equal(m.counters['discovery.stale_refresh'], 1);
  assert.equal(m.counters['discovery.stale_inflight'], 1);
  assert.equal(m.counters['discovery.inflight'], 2);

  assert.equal(m.latencyMs['discovery.cold_fresh'].count, 1);
  assert.equal(m.latencyMs['discovery.cold_inflight'].count, 1);
  assert.equal(m.latencyMs['discovery.stale_refresh'].count, 1);
  assert.equal(m.latencyMs['discovery.stale_inflight'].count, 1);
  assert.equal(m.latencyMs['discovery.inflight'].count, m.counters['discovery.inflight']);
  assert.equal(m.latencyMs['discovery.warm'].count, 1);

  assert.equal(m.latencyMs['stream.cold_fresh'].count, 1);
  assert.equal(m.latencyMs['stream.cold_inflight'].count, 1);
  assert.equal(m.latencyMs['stream.stale_refresh'].count, 1);
  assert.equal(m.latencyMs['stream.stale_inflight'].count, 1);
  assert.equal(m.latencyMs['stream.inflight'].count, 2);
  assert.equal(m.latencyMs['stream.warm'].count, 1);
  assert.equal(m.latencyMs['stream.stale'].count, 2);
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

const nzbXml = (host, title) =>
  `<?xml version="1.0"?><rss xmlns:newznab="http://www.newznab.com/DTD/2010/feeds/attributes/" version="2.0"><channel><item><title>${title}</title><enclosure url="https://${host}/get?id=1" length="1500000000" /><newznab:attr name="size" value="1500000000" /><newznab:attr name="grabs" value="10" /></item></channel></rss>`;

function assertCleanPublicHealth(bodyText, health, forbiddenStrings) {
  for (const s of forbiddenStrings) {
    assert.equal(bodyText.includes(s), false, `public /health must NOT leak "${s}"`);
  }
  const keys = Object.keys(health.sources || {});
  const newznabKeys = keys.filter((k) => k.toLowerCase().includes('newznab'));
  assert.ok(newznabKeys.length <= 1, `expected at most 1 aggregate newznab key, got ${JSON.stringify(newznabKeys)}`);
  for (const [id, entry] of Object.entries(health.sources || {})) {
    assert.match(id, /^[a-z0-9][a-z0-9_-]*$/i, `unsafe source key leaked in /health: ${id}`);
    assert.ok(entry.samples > 0, `public /health must not emit zero-sample row for ${id}`);
  }
}

test('P0: public /health never leaks admin Newznab hostnames, URLs, credentials, or per-host rows across 429, cooldown, expiry, and recovery', async (t) => {
  setup(t);
  let now = 20_000_000;
  t.mock.method(Date, 'now', () => now);
  const alphaHost = 'admin-alpha.private.example';
  const betaHost = 'admin-beta.private.example';
  const alphaKey = 'APIKEY_ALPHA_999';
  const betaKey = 'APIKEY_BETA_888';
  adminSaveIndexers({
    newznab: [
      { name: 'AdminAlpha', url: `https://${alphaHost}/api`, apiKey: alphaKey },
      { name: 'AdminBeta', url: `https://${betaHost}/api`, apiKey: betaKey },
    ],
  });

  const hits = { alpha: 0, beta: 0 };
  const modes = { alpha: 200, beta: 200 };
  globalThis.fetch = async (input) => {
    const u = new URL(String(input));
    if (u.hostname === alphaHost) {
      hits.alpha++;
      if (modes.alpha !== 200) return new Response('rate limit', { status: modes.alpha });
      return new Response(nzbXml(alphaHost, 'AdminTest.2025.1080p.mkv'), { status: 200, headers: { 'content-type': 'application/xml' } });
    }
    if (u.hostname === betaHost) {
      hits.beta++;
      if (modes.beta !== 200) return new Response('rate limit', { status: modes.beta });
      return new Response(nzbXml(betaHost, 'AdminTest.2025.1080p.mkv'), { status: 200, headers: { 'content-type': 'application/xml' } });
    }
    return new Response('unexpected', { status: 500 });
  };

  const runOnce = async (imdbId) => {
    const tasks = newznab.tasks({
      type: 'movie',
      imdbId,
      name: 'AdminTest',
      user: { usenetEnabled: true, userNewznab: [] },
    });
    for (const task of tasks) await settle(task.label, task.run, 'newznab');
  };

  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const forbidden = [alphaHost, betaHost, alphaKey, betaKey, 'AdminAlpha', 'AdminBeta', 'newznab:'];
  const fetchHealth = async () => {
    const bodyText = await NATIVE_FETCH(`${base}/health`).then((r) => r.text());
    const health = JSON.parse(bodyText);
    assertCleanPublicHealth(bodyText, health, forbidden);
    return health;
  };

  // A. Both succeed
  await runOnce('tt9960001');
  assert.deepEqual(hits, { alpha: 1, beta: 1 });
  let h = await fetchHealth();
  assert.equal(h.sources.newznab.ok, 2);
  assert.equal(h.sources.newznab.samples, 2);
  assert.equal(h.sources.newznab.status, 'ok');
  assert.equal(h.sources.newznab.cooldown.active, false);

  // B. Alpha returns HTTP 429 while Beta keeps succeeding (partial cooldown -> degraded)
  now += 500;
  modes.alpha = 429;
  await runOnce('tt9960002');
  assert.deepEqual(hits, { alpha: 2, beta: 2 });
  h = await fetchHealth();
  assert.equal(h.sources.newznab.cooldown.active, true);
  assert.equal(h.sources.newznab.status, 'degraded');

  // Next request skips Alpha via internal per-host guard while Beta still fetches
  now += 500;
  await runOnce('tt9960003');
  assert.deepEqual(hits, { alpha: 2, beta: 3 }, 'Alpha must be skipped while cooling down; Beta must still be queried');
  assert.ok((snapshot().counters['source.newznab.cooldown_skip'] || 0) >= 1);

  // C. Beta also returns HTTP 429 -> all active admin indexers cooling down -> status 'cooldown'
  now += 500;
  modes.beta = 429;
  await runOnce('tt9960004');
  assert.deepEqual(hits, { alpha: 2, beta: 4 });
  h = await fetchHealth();
  assert.equal(h.sources.newznab.status, 'cooldown');
  assert.equal(h.sources.newznab.cooldown.active, true);
  assert.ok(h.sources.newznab.cooldown.remainingSec > 0);

  // D. Cooldown expiry (+61s)
  now += 61_000;
  h = await fetchHealth();
  assert.equal(h.sources.newznab.cooldown.active, false);
  assert.equal(h.sources.newznab.cooldown.remainingSec, 0);

  // E. Recovery on both hosts
  modes.alpha = 200;
  modes.beta = 200;
  for (let i = 0; i < 6; i++) {
    now += 1000;
    await runOnce(`tt996001${i}`);
  }
  assert.ok(hits.alpha > 2 && hits.beta > 4);
  h = await fetchHealth();
  assert.equal(h.sources.newznab.cooldown.active, false);
  assert.equal(h.sources.newznab.cooldown.strikes, 0);
  assert.equal(h.sources.newznab.status, 'ok');
});

test('P0: public /health isolates user-configured Newznab indexers and never leaks hostnames, credentials, or cooldown state', async (t) => {
  setup(t);
  let now = 30_000_000;
  t.mock.method(Date, 'now', () => now);
  _setLookup(async () => [{ address: '93.184.215.14', family: 4 }]);

  const userHost1 = 'user-secret-one.example';
  const userHost2 = 'user-secret-two.example';
  const userKey1 = 'USER_SECRET_1';
  const userKey2 = 'USER_SECRET_2';
  const userList = [
    { name: 'UserOne', url: `https://${userHost1}/api`, apiKey: userKey1 },
    { name: 'UserTwo', url: `https://${userHost2}/api`, apiKey: userKey2 },
  ];

  const hits = { one: 0, two: 0 };
  const modes = { one: 200, two: 200 };
  globalThis.fetch = async (input) => {
    const u = new URL(String(input));
    if (u.hostname === userHost1) {
      hits.one++;
      if (modes.one !== 200) return new Response('rate limit', { status: modes.one });
      return new Response(nzbXml(userHost1, 'UserTest.2025.1080p.mkv'), { status: 200, headers: { 'content-type': 'application/xml' } });
    }
    if (u.hostname === userHost2) {
      hits.two++;
      if (modes.two !== 200) return new Response('rate limit', { status: modes.two });
      return new Response(nzbXml(userHost2, 'UserTest.2025.1080p.mkv'), { status: 200, headers: { 'content-type': 'application/xml' } });
    }
    return new Response('unexpected', { status: 500 });
  };

  const runOnce = async (imdbId) => {
    const tasks = newznab.tasks({
      type: 'movie',
      imdbId,
      name: 'UserTest',
      user: { usenetEnabled: true, userNewznab: userList },
    });
    for (const task of tasks) await settle(task.label, task.run, 'newznab');
  };

  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const forbidden = [userHost1, userHost2, userKey1, userKey2, 'UserOne', 'UserTwo', 'newznab:'];
  const fetchHealth = async () => {
    const bodyText = await NATIVE_FETCH(`${base}/health`).then((r) => r.text());
    const health = JSON.parse(bodyText);
    assertCleanPublicHealth(bodyText, health, forbidden);
    return health;
  };

  // Both succeed
  await runOnce('tt9961001');
  assert.deepEqual(hits, { one: 1, two: 1 });
  let h = await fetchHealth();
  assert.equal(h.sources.newznab.cooldown.active, false);

  // User indexer 1 hits HTTP 429 -> skipped internally, indexer 2 keeps working, global /health cooldown stays inactive
  now += 500;
  modes.one = 429;
  await runOnce('tt9961002');
  assert.deepEqual(hits, { one: 2, two: 2 });
  h = await fetchHealth();
  assert.equal(h.sources.newznab.cooldown.active, false, 'user-configured indexer 429 must not toggle global /health cooldown');

  now += 500;
  await runOnce('tt9961003');
  assert.deepEqual(hits, { one: 2, two: 3 }, 'user indexer 1 must still obey internal per-host cooldown');

  // Cooldown expires and recovers cleanly
  now += 61_000;
  modes.one = 200;
  await runOnce('tt9961004');
  assert.deepEqual(hits, { one: 3, two: 4 });
  h = await fetchHealth();
  assert.equal(h.sources.newznab.cooldown.active, false);
  assert.equal(h.sources.newznab.cooldown.strikes, 0);
});

test('P1: upstream latency excludes cooldown skips, separates queue wait and cache hits from actual attempts', async (t) => {
  setup(t);

  // Part A: Exact independent repro — 1 actual upstream request taking 102ms + 24 cooldown skips
  const g = createHostGuard('repro-p1', { maxConcurrent: 1, minGapMs: 0, baseCooldownMs: 60_000, maxCooldownMs: 300_000 });
  await settle('repro-p1', () => g.run(async () => {
    await wait(102);
    const err = new Error('HTTP 429');
    err.status = 429;
    throw err;
  }), 'repro-p1');
  for (let i = 0; i < 24; i++) {
    await settle('repro-p1', () => g.run(async () => 'never'), 'repro-p1');
  }
  let m = snapshot();
  assert.equal(m.counters['source.repro-p1.attempts'], 1);
  assert.equal(m.counters['source.repro-p1.fail'], 1);
  assert.equal(m.counters['source.repro-p1.ok'] || 0, 0);
  assert.equal(m.counters['source.repro-p1.cooldown_skip'], 24);
  assert.equal(m.counters['source.cooldown_skip'], 24);
  assert.equal(m.latencyMs['source.repro-p1'].count, 1, 'cooldown skips must never enter source upstream latency');
  assert.ok(m.latencyMs['source.repro-p1'].p50 >= 95, `expected p50 >= 95ms, got ${m.latencyMs['source.repro-p1'].p50}ms`);
  assert.ok(m.latencyMs['source.repro-p1'].p95 >= 95, `expected p95 >= 95ms, got ${m.latencyMs['source.repro-p1'].p95}ms`);
  assert.ok(m.latencyMs['source.repro-p1'].max >= 95);
  assert.equal(m.latencyMs['source.repro-p1.upstream'].count, 1);
  assert.equal(m.latencyMs['source.repro-p1.fail'].count, 1);
  assert.equal(m.latencyMs['source.repro-p1.cooldown_skip'].count, 24);

  // Part B: Queue wait + minGapMs separated from actual upstream execution time
  const gq = createHostGuard('repro-queue', { maxConcurrent: 1, minGapMs: 60, baseCooldownMs: 60_000 });
  await Promise.all([
    settle('repro-queue', () => gq.run(async () => { await wait(50); return ['a']; }), 'repro-queue'),
    settle('repro-queue', () => gq.run(async () => { await wait(50); return ['b']; }), 'repro-queue'),
  ]);
  m = snapshot();
  assert.equal(m.counters['source.repro-queue.attempts'], 2);
  assert.equal(m.counters['source.repro-queue.ok'], 2);
  assert.ok((m.counters['source.repro-queue.queue_wait'] || 0) >= 1);
  assert.equal(m.latencyMs['source.repro-queue'].count, 2);
  assert.ok(m.latencyMs['source.repro-queue'].max < 105, `upstream latency must not include queue/gap wait (got ${m.latencyMs['source.repro-queue'].max}ms)`);
  assert.ok(m.latencyMs['source.repro-queue.queue_wait'].max >= 90, `expected queue wait >= 90ms, got ${m.latencyMs['source.repro-queue.queue_wait'].max}ms`);

  // Part C: Cache hits separated from actual upstream latency in Newznab
  adminSaveIndexers({ newznab: [{ name: 'CacheSep', url: 'https://cache-sep.private.example/api', apiKey: 'CACHE_KEY' }] });
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount++;
    await wait(45);
    return new Response(nzbXml('cache-sep.private.example', 'CacheSep.2025.1080p.mkv'), { status: 200, headers: { 'content-type': 'application/xml' } });
  };
  const runCacheTest = async () => {
    const tasks = newznab.tasks({
      type: 'movie',
      imdbId: 'tt9962001',
      name: 'CacheSep',
      user: { usenetEnabled: true, userNewznab: [] },
    });
    for (const task of tasks) await settle(task.label, task.run, 'newznab');
  };
  await runCacheTest();
  await runCacheTest();
  assert.equal(fetchCount, 1);
  m = snapshot();
  assert.equal(m.counters['source.newznab.attempts'], 1);
  assert.equal(m.counters['source.newznab.cache_hit'], 1);
  assert.equal(m.counters['source.newznab.ok'], 2);
  assert.equal(m.latencyMs['source.newznab'].count, 1, 'cache hit must not pollute upstream latency');
  assert.ok(m.latencyMs['source.newznab'].p95 >= 35, `expected newznab p95 >= 35ms, got ${m.latencyMs['source.newznab'].p95}ms`);
  assert.equal(m.latencyMs['source.newznab.cache_hit'].count, 1);
});

test('P1: coalesced identical Newznab requests (1, 5, 20, 50) count exactly 1 upstream attempt and track followers separately', async (t) => {
  setup(t);
  adminSaveIndexers({ newznab: [{ name: 'CoalMatrix', url: 'https://coal-matrix.private.example/api', apiKey: 'COAL_KEY' }] });

  for (const [idx, n] of [1, 5, 20, 50].entries()) {
    resetMetrics();
    resetHostGuards();
    clearNewznabCache();
    let fetches = 0;
    globalThis.fetch = async () => {
      fetches++;
      await wait(60);
      return new Response(nzbXml('coal-matrix.private.example', `Coal${n}.2025.1080p.mkv`), { status: 200, headers: { 'content-type': 'application/xml' } });
    };
    const imdbId = `tt997000${idx}`;
    const runOne = () => {
      const tasks = newznab.tasks({
        type: 'movie',
        imdbId,
        name: `Coal${n}`,
        user: { usenetEnabled: true, userNewznab: [] },
      });
      return Promise.all(tasks.map((task) => settle(task.label, task.run, 'newznab')));
    };
    await Promise.all(Array.from({ length: n }, () => runOne()));
    const m = snapshot();
    assert.equal(fetches, 1, `N=${n}: expected exactly 1 HTTP fetch`);
    assert.equal(m.counters['source.newznab.attempts'], 1, `N=${n}: attempts must equal 1`);
    assert.equal(m.counters['source.newznab.upstream_ok'], 1, `N=${n}: upstream_ok must equal 1`);
    assert.equal(m.counters['source.newznab.upstream_fail'] || 0, 0, `N=${n}: upstream_fail must equal 0`);
    assert.equal(m.counters['source.newznab.ok'], n, `N=${n}: logical ok counter preserved`);
    assert.equal(m.counters['source.newznab.coalesced'] || 0, n - 1, `N=${n}: coalesced count must equal N-1`);
    assert.equal(m.latencyMs['source.newznab'].count, 1, `N=${n}: source.newznab latency count must be 1`);
    assert.equal(m.latencyMs['source.newznab.upstream'].count, 1, `N=${n}: upstream latency count must be 1`);
    assert.equal(m.latencyMs['source.newznab.ok'].count, 1, `N=${n}: ok latency count must be 1`);
    assert.equal(m.latencyMs['source.newznab.coalesced']?.count || 0, n - 1, `N=${n}: coalesced latency count must equal N-1`);
    assert.ok(m.latencyMs['source.newznab.upstream'].p95 >= 50, `N=${n}: leader upstream latency should reflect ~60ms fetch`);
  }
});

test('P1: coalesced 429, 503, and timeout failures count 1 upstream attempt, skip during cooldown, report meaningful /health samples, and recover', async (t) => {
  setup(t);
  let now = 40_000_000;
  t.mock.method(Date, 'now', () => now);
  adminSaveIndexers({ newznab: [{ name: 'CoalFail', url: 'https://coal-fail.private.example/api', apiKey: 'FAIL_KEY' }] });

  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const runBatch = (imdbId, n = 5) => Promise.all(Array.from({ length: n }, () => {
    const tasks = newznab.tasks({
      type: 'movie',
      imdbId,
      name: 'CoalFail',
      user: { usenetEnabled: true, userNewznab: [] },
    });
    return Promise.all(tasks.map((task) => settle(task.label, task.run, 'newznab')));
  }));

  // 1. HTTP 429 — 5 concurrent -> 1 fetch, 1 attempt, 4 coalesced, logical fail=5, /health samples=1
  let fetches = 0;
  globalThis.fetch = async () => {
    fetches++;
    await wait(30);
    return new Response('rate limited', { status: 429 });
  };
  await runBatch('tt9971001', 5);
  let m = snapshot();
  assert.equal(fetches, 1);
  assert.equal(m.counters['source.newznab.attempts'], 1);
  assert.equal(m.counters['source.newznab.upstream_fail'], 1);
  assert.equal(m.counters['source.newznab.coalesced'], 4);
  assert.equal(m.counters['source.newznab.fail'], 5);
  assert.equal(m.latencyMs['source.newznab.upstream'].count, 1);
  assert.equal(m.latencyMs['source.newznab.fail'].count, 1);
  assert.equal(m.latencyMs['source.newznab.coalesced'].count, 4);

  // Follow-up request during cooldown triggers cooldown_skip (no extra fetch or attempt)
  await runBatch('tt9971002', 1);
  m = snapshot();
  assert.equal(fetches, 1);
  assert.equal(m.counters['source.newznab.attempts'], 1);
  assert.equal(m.counters['source.newznab.cooldown_skip'], 1);

  // /health reports 1 real upstream sample (NOT 5 logical failures)
  let h = await NATIVE_FETCH(`${base}/health`).then((r) => r.json());
  assert.equal(h.sources.newznab.samples, 1);
  assert.equal(h.sources.newznab.insufficientData, true);
  assert.equal(h.sources.newznab.status, 'cooldown');

  // After cooldown expires, still 1 sample -> insufficient_data (NOT down)
  now += 61_000;
  h = await NATIVE_FETCH(`${base}/health`).then((r) => r.json());
  assert.equal(h.sources.newznab.samples, 1);
  assert.equal(h.sources.newznab.insufficientData, true);
  assert.equal(h.sources.newznab.status, 'insufficient_data');

  // 2. HTTP 503 — 5 concurrent -> +1 fetch, +1 attempt, +4 coalesced
  globalThis.fetch = async () => {
    fetches++;
    await wait(30);
    return new Response('unavailable', { status: 503 });
  };
  await runBatch('tt9971003', 5);
  m = snapshot();
  assert.equal(fetches, 2);
  assert.equal(m.counters['source.newznab.attempts'], 2);
  assert.equal(m.counters['source.newznab.upstream_fail'], 2);
  assert.equal(m.counters['source.newznab.coalesced'], 8);
  assert.equal(m.latencyMs['source.newznab.upstream'].count, 2);

  // 3. Timeout (AbortError) — advance past 2nd-strike backoff (120s)
  now += 121_000;
  globalThis.fetch = async () => {
    fetches++;
    await wait(30);
    throw new DOMException('timeout', 'AbortError');
  };
  await runBatch('tt9971004', 5);
  m = snapshot();
  assert.equal(fetches, 3);
  assert.equal(m.counters['source.newznab.attempts'], 3);
  assert.equal(m.counters['source.newznab.upstream_fail'], 3);
  assert.equal(m.counters['source.newznab.coalesced'], 12);
  assert.equal(m.latencyMs['source.newznab.upstream'].count, 3);

  // 4. Recovery after 3rd-strike backoff (240s)
  now += 241_000;
  globalThis.fetch = async () => {
    fetches++;
    await wait(20);
    return new Response(nzbXml('coal-fail.private.example', 'CoalFail.2025.1080p.mkv'), { status: 200, headers: { 'content-type': 'application/xml' } });
  };
  await runBatch('tt9971005', 5);
  m = snapshot();
  assert.equal(fetches, 4);
  assert.equal(m.counters['source.newznab.attempts'], 4);
  assert.equal(m.counters['source.newznab.upstream_ok'], 1);
  assert.equal(m.counters['source.newznab.upstream_fail'], 3);
  assert.equal(m.counters['source.newznab.coalesced'], 16);
  assert.equal(m.latencyMs['source.newznab.upstream'].count, 4);
  h = await NATIVE_FETCH(`${base}/health`).then((r) => r.json());
  assert.equal(h.sources.newznab.cooldown.active, false);
  assert.equal(h.sources.newznab.cooldown.strikes, 0);
  assert.equal(h.sources.newznab.samples, 4);
});

test('P1: mixed cache hits, coalesced followers, and real fetches maintain exact upstream attempt parity', async (t) => {
  setup(t);
  adminSaveIndexers({ newznab: [{ name: 'MixIdx', url: 'https://mix-idx.private.example/api', apiKey: 'MIX_KEY' }] });
  let fetches = 0;
  globalThis.fetch = async (input) => {
    fetches++;
    const u = new URL(String(input));
    const ep = u.searchParams.get('ep');
    await wait(45);
    const title = ep ? `MixShow.S01E0${ep}.1080p.mkv` : 'MixShow.S01E01.1080p.mkv';
    return new Response(nzbXml('mix-idx.private.example', title), { status: 200, headers: { 'content-type': 'application/xml' } });
  };

  const runEp = (episode) => {
    const tasks = newznab.tasks({
      type: 'series',
      imdbId: 'tt9972001',
      name: 'MixShow',
      season: 1,
      episode,
      user: { usenetEnabled: true, userNewznab: [] },
    });
    return Promise.all(tasks.map((task) => settle(task.label, task.run, 'newznab')));
  };

  // S01E01: ep query + season query -> 2 real fetches
  await runEp(1);
  // S01E02: ep query (real fetch) + season query (cache hit!) -> +1 real fetch, +1 cache hit
  await runEp(2);
  // Concurrent S01E03 + S01E03: ep query coalesced (1 real fetch + 1 coalesced) + season cache hit (2 cache hits)
  await Promise.all([runEp(3), runEp(3)]);

  const m = snapshot();
  assert.equal(fetches, 4);
  assert.equal(m.counters['source.newznab.attempts'], fetches, 'attempts must match exact real HTTP fetches');
  assert.equal(m.latencyMs['source.newznab.upstream'].count, fetches, 'upstream latency count must match exact real HTTP fetches');
  assert.equal(m.counters['source.newznab.cache_hit'], 3);
  assert.equal(m.counters['source.newznab.coalesced'], 1);
  assert.equal(m.counters['source.newznab.ok'], 4);
});

test('P1: Newznab and TorBox Search preserve account isolation while coalescing same-account requests', async (t) => {
  setup(t);
  _setLookup(async () => [{ address: '93.184.215.14', family: 4 }]);

  // Part A: Two distinct user Newznab API keys NEVER coalesce across accounts
  let nzbFetches = 0;
  let tbFetches = 0;
  globalThis.fetch = async (input) => {
    const u = new URL(String(input));
    if (u.hostname === 'iso-nzb.example') {
      nzbFetches++;
      await wait(40);
      return new Response(nzbXml('iso-nzb.example', 'IsoFilm.2025.1080p.mkv'), { status: 200, headers: { 'content-type': 'application/xml' } });
    }
    if (u.hostname === 'api.torbox.app' && u.pathname === '/v1/api/downloads/search') {
      tbFetches++;
      await wait(50);
      return jsonResp({ success: true, data: [] });
    }
    return jsonResp({ error: 'unexpected' }, 500);
  };

  const runUserNzb = (apiKey) => {
    const tasks = newznab.tasks({
      type: 'movie',
      imdbId: 'tt9973001',
      name: 'IsoFilm',
      user: { usenetEnabled: true, userNewznab: [{ name: 'Iso', url: 'https://iso-nzb.example/api', apiKey }] },
    });
    return Promise.all(tasks.map((task) => settle(task.label, task.run, 'newznab')));
  };
  await Promise.all([runUserNzb('KEY_A'), runUserNzb('KEY_B')]);
  let m = snapshot();
  assert.equal(nzbFetches, 2, 'different account API keys must never coalesce');
  assert.equal(m.counters['source.newznab.attempts'], 2);
  assert.equal(m.counters['source.newznab.coalesced'] || 0, 0);

  // Part B: TorBox Search coalesces 5 identical same-account calls (1 attempt, 4 coalesced)
  const runTb = (key) => {
    const tasks = torboxSearch.tasks({
      type: 'movie',
      imdbId: 'tt9973002',
      name: 'IsoTbFilm',
      meta: { name: 'IsoTbFilm', year: 2025 },
      user: { provider: 'torbox', key, usenetEnabled: false },
    });
    return Promise.all(tasks.map((task) => settle(task.label, task.run, 'torbox-search')));
  };
  await Promise.all(Array.from({ length: 5 }, () => runTb('TB_SAME_KEY')));
  m = snapshot();
  assert.equal(tbFetches, 1, 'same-account concurrent TorBox searches must coalesce to 1 fetch');
  assert.equal(m.counters['source.torbox-search.attempts'], 1);
  assert.equal(m.counters['source.torbox-search.upstream_ok'], 1);
  assert.equal(m.counters['source.torbox-search.coalesced'], 4);
  assert.equal(m.counters['torbox_search.coalesced'], 4);
  assert.equal(m.counters['source.torbox-search.ok'], 5);
  assert.equal(m.latencyMs['source.torbox-search.upstream'].count, 1);
  assert.equal(m.latencyMs['source.torbox-search.coalesced'].count, 4);

  // Different TorBox account never coalesces with TB_SAME_KEY
  await Promise.all([runTb('TB_KEY_X'), runTb('TB_KEY_Y')]);
  m = snapshot();
  assert.equal(tbFetches, 3, 'different TorBox accounts must issue separate fetches');
  assert.equal(m.counters['source.torbox-search.attempts'], 3);
  assert.equal(m.latencyMs['source.torbox-search.upstream'].count, 3);
});

test('P1: latency histogram respects the 500-sample ring buffer while counters retain full totals', () => {
  resetMetrics();
  for (let i = 0; i < 520; i++) {
    inc('discovery.inflight');
    observe('discovery.inflight', i);
  }
  const m = snapshot();
  assert.equal(m.counters['discovery.inflight'], 520);
  assert.equal(m.latencyMs['discovery.inflight'].count, Math.min(520, 500));
  assert.equal(m.latencyMs['discovery.inflight'].max, 519);
});
