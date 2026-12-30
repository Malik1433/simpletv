import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

process.env.DB_PATH = ':memory:';
process.env.NODE_ENV = 'test';

import { quiet, hash } from './test/fetch-mock.js';
import { normalizeConfig } from './config.js';
import { getStreams } from './addon.js';
import { getDb } from './db.js';
import { adminSaveIndexers } from './billing.js';
import { createStoredConfig } from './config-store.js';
import { accountTag } from './account-tag.js';
import { _setLookup } from './ssrf.js';
import { findTorrents, clearPrivateLibraryCache, clearPrivateUsenetCache } from './sources/index.js';
import { clearNewznabCache } from './sources/newznab.js';
import { resetTorboxSearchState } from './sources/torbox-search.js';
import { resetHostGuards } from './sources/util.js';
import { _setTrackReader, knownTracks } from './track-probe.js';
import { app } from './index.js';

const NATIVE_FETCH = globalThis.fetch;
const md5 = (s) => crypto.createHash('md5').update(String(s)).digest('hex');
const makeHash = (n) => Number(n).toString(16).padStart(40, '0');

function jsonResp(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function xmlResp(xml, status = 200) {
  return new Response(xml, {
    status,
    headers: { 'content-type': 'application/xml' },
  });
}

function nzbXml(items) {
  const body = items.map((it) => `
    <item>
      <title>${it.title}</title>
      <enclosure url="${it.url}" length="${it.size}" type="application/x-nzb" />
      <newznab:attr name="size" value="${it.size}" />
      <newznab:attr name="grabs" value="${it.grabs || 10}" />
    </item>`).join('');
  return `<?xml version="1.0"?><rss version="2.0" xmlns:newznab="http://www.newznab.com/DTD/2010/feeds/attributes/"><channel>${body}</channel></rss>`;
}

function extractStableIds(streams) {
  return [...new Set(streams.map((s) => {
    const m = /\/(?:playback|resolve)\/[^/]+\/([a-f0-9]{32,40})(?:\/|\?|$)/i.exec(s.url || '');
    return m ? m[1].toLowerCase() : null;
  }).filter(Boolean))].sort();
}

function filterUsenetCheck(init, entries) {
  let reqHashes = null;
  try {
    const parsed = init?.body ? JSON.parse(init.body) : null;
    if (Array.isArray(parsed?.hashes)) reqHashes = new Set(parsed.hashes.map((x) => String(x).toLowerCase()));
  } catch { /* ignore */ }
  const rows = reqHashes ? entries.filter((e) => reqHashes.has(e.hash.toLowerCase())) : entries;
  return jsonResp({
    success: true,
    data: rows.map((n) => ({ hash: n.hash, files: [{ id: 1, name: n.title, size: n.size }] })),
  });
}

function setupCleanState(t) {
  quiet(t);
  const prevMode = process.env.TORBOX_SEARCH_MODE;
  const prevBase = process.env.TORBOX_SEARCH_API_BASE;
  delete process.env.TORBOX_SEARCH_MODE;
  delete process.env.TORBOX_SEARCH_API_BASE;
  resetHostGuards();
  resetTorboxSearchState();
  clearNewznabCache();
  clearPrivateUsenetCache();
  clearPrivateLibraryCache();
  adminSaveIndexers({ newznab: [], torznab: [] });
  _setLookup(async () => [{ address: '93.184.216.34' }]);
  t.after(() => {
    globalThis.fetch = NATIVE_FETCH;
    if (prevMode === undefined) delete process.env.TORBOX_SEARCH_MODE; else process.env.TORBOX_SEARCH_MODE = prevMode;
    if (prevBase === undefined) delete process.env.TORBOX_SEARCH_API_BASE; else process.env.TORBOX_SEARCH_API_BASE = prevBase;
    resetHostGuards();
    resetTorboxSearchState();
    clearNewznabCache();
    clearPrivateUsenetCache();
    clearPrivateLibraryCache();
    adminSaveIndexers({ newznab: [], torznab: [] });
    _setTrackReader();
    _setLookup();
  });
}

function hasFfmpeg() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

test('P0 slow TorBox library: langFirst=false recovers delayed German on same ID [3,4,4,4] without SQLite leak', async (t) => {
  setupCleanState(t);
  const db = getDb();
  const id = 'tt9930101';
  const pubRows = [1, 2, 3].map((j) => ({
    infoHash: makeHash(10 + j),
    title: `ReviewLib.2025.1080p.English.WEB-DL.E${j}.mkv`,
    size: 1e9,
    seeders: 10,
    source: 'Torrentio',
  }));
  const libRow = {
    hash: makeHash(99),
    name: 'ReviewLib.2025.2160p.German.TorBoxLib.mkv',
    download_type: 'torrent',
    size: 2e9,
  };
  const byHash = new Map([...pubRows.map((r) => [r.infoHash, r]), [libRow.hash, { infoHash: libRow.hash, title: libRow.name, size: libRow.size }]]);
  db.titles.put(`movie:${id}`, { name: 'ReviewLib', year: 2025 });
  db.torrents.saveForStremId(id, pubRows);
  db.scrapes.record(id, pubRows.length);

  let libCalls = 0;
  globalThis.fetch = async (input) => {
    const u = String(input);
    if (/downloads\/search/.test(u)) {
      libCalls++;
      await wait(1400);
      return jsonResp({ success: true, data: [libRow] });
    }
    if (/torrents\/checkcached/.test(u)) {
      const rows = new URL(u).searchParams.get('hash').split(',').map((h) => byHash.get(h)).filter(Boolean);
      await wait(30);
      return jsonResp({ data: rows.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
    }
    return jsonResp({ error: `unexpected ${u}` }, 404);
  };

  const cfg = normalizeConfig({
    provider: 'torbox',
    providerKey: 'syn-slow-lib-false',
    disableUncached: true,
    preferredLang: ['german'],
    langFirst: false,
  });

  const counts = [];
  const hasGerman = [];
  const latencies = [];
  let lastStreams = [];
  for (let i = 0; i < 4; i++) {
    const t0 = performance.now();
    const streams = await getStreams({ type: 'movie', id, cfg, baseUrl: 'https://test.invalid' });
    latencies.push(Math.round(performance.now() - t0));
    counts.push(streams.length);
    hasGerman.push(extractStableIds(streams).includes(libRow.hash));
    lastStreams = streams;
    if (i === 0) await wait(1600); // allow background library fetch to finish
  }

  assert.deepEqual(counts, [3, 4, 4, 4]);
  assert.deepEqual(hasGerman, [false, true, true, true]);
  assert.ok(latencies[0] <= 500, `req1 expected <= 500ms, got ${latencies[0]}ms`);
  for (let i = 1; i < 4; i++) {
    assert.ok(latencies[i] <= 500, `req${i + 1} expected <= 500ms, got ${latencies[i]}ms`);
  }
  assert.deepEqual(extractStableIds(lastStreams), [...pubRows.map((r) => r.infoHash), libRow.hash].sort());
  assert.equal(libCalls, 1, 'warm repeats must reuse bounded privateLibraryCache without re-hitting TorBox');
  assert.equal(db.torrents.listForStremId(id).some((r) => r.infoHash === libRow.hash), false, 'private library item must never enter SQLite');
});

test('P0 slow TorBox library: langFirst=true waits for delayed German and caches [4,4,4,4]', async (t) => {
  setupCleanState(t);
  const db = getDb();
  const id = 'tt9930102';
  const pubRows = [1, 2, 3].map((j) => ({
    infoHash: makeHash(20 + j),
    title: `ReviewLibFirst.2025.1080p.English.WEB-DL.E${j}.mkv`,
    size: 1e9,
    seeders: 10,
    source: 'Torrentio',
  }));
  const libRow = {
    hash: makeHash(98),
    name: 'ReviewLibFirst.2025.2160p.German.TorBoxLib.mkv',
    download_type: 'torrent',
    size: 2e9,
  };
  const byHash = new Map([...pubRows.map((r) => [r.infoHash, r]), [libRow.hash, { infoHash: libRow.hash, title: libRow.name, size: libRow.size }]]);
  db.titles.put(`movie:${id}`, { name: 'ReviewLibFirst', year: 2025 });
  db.torrents.saveForStremId(id, pubRows);
  db.scrapes.record(id, pubRows.length);

  let libCalls = 0;
  globalThis.fetch = async (input) => {
    const u = String(input);
    if (/downloads\/search/.test(u)) {
      libCalls++;
      await wait(1400);
      return jsonResp({ success: true, data: [libRow] });
    }
    if (/torrents\/checkcached/.test(u)) {
      const rows = new URL(u).searchParams.get('hash').split(',').map((h) => byHash.get(h)).filter(Boolean);
      await wait(30);
      return jsonResp({ data: rows.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
    }
    return jsonResp({ error: `unexpected ${u}` }, 404);
  };

  const cfg = normalizeConfig({
    provider: 'torbox',
    providerKey: 'syn-slow-lib-true',
    disableUncached: true,
    preferredLang: ['german'],
    langFirst: true,
  });

  const counts = [];
  const hasGerman = [];
  const latencies = [];
  for (let i = 0; i < 4; i++) {
    const t0 = performance.now();
    const streams = await getStreams({ type: 'movie', id, cfg, baseUrl: 'https://test.invalid' });
    latencies.push(Math.round(performance.now() - t0));
    counts.push(streams.length);
    hasGerman.push(extractStableIds(streams).includes(libRow.hash));
  }

  assert.deepEqual(counts, [4, 4, 4, 4]);
  assert.deepEqual(hasGerman, [true, true, true, true]);
  assert.equal(libCalls, 1);
  for (let i = 1; i < 4; i++) {
    assert.ok(latencies[i] <= 500, `warm req${i + 1} expected <= 500ms, got ${latencies[i]}ms`);
  }
});

test('P0 slow TorBox library: language diversity (German, Hindi, Urdu, English) + Usenet library + both langFirst modes', async (t) => {
  setupCleanState(t);
  const db = getDb();
  const langs = [
    { name: 'german', token: 'German', code: 'de', langFirst: false },
    { name: 'hindi', token: 'Hindi', code: 'hi', langFirst: true },
    { name: 'urdu', token: 'Urdu', code: 'ur', langFirst: false },
    { name: 'english', token: 'English', code: 'en', langFirst: true },
  ];

  for (let idx = 0; idx < langs.length; idx++) {
    const lang = langs[idx];
    const id = `tt993020${idx}`;
    const pubRows = [1, 2, 3].map((j) => ({
      infoHash: makeHash(idx * 100 + j),
      title: `LangDiv.2025.1080p.${lang.name === 'english' ? 'French' : 'English'}.WEB-DL.G${j}.mkv`,
      size: 1e9,
      seeders: 10,
      source: 'Torrentio',
    }));
    const libTorrent = {
      hash: makeHash(idx * 100 + 50),
      name: `LangDiv.2025.2160p.${lang.token}.LibTorrent.mkv`,
      download_type: 'torrent',
      size: 2e9,
    };
    const libUsenetHash = md5(`torbox-lib-usenet-${id}-${lang.code}`);
    const libUsenet = {
      hash: libUsenetHash,
      name: `LangDiv.2025.2160p.${lang.token}.LibUsenet.mkv`,
      download_type: 'usenet',
      size: 2.2e9,
    };
    const byHash = new Map([
      ...pubRows.map((r) => [r.infoHash, r]),
      [libTorrent.hash, { infoHash: libTorrent.hash, title: libTorrent.name, size: libTorrent.size }],
    ]);
    db.titles.put(`movie:${id}`, { name: 'LangDiv', year: 2025 });
    db.torrents.saveForStremId(id, pubRows);
    db.scrapes.record(id, pubRows.length);

    globalThis.fetch = async (input, init) => {
      const u = String(input);
      if (/downloads\/search/.test(u)) {
        await wait(600);
        return jsonResp({ success: true, data: [libTorrent, libUsenet] });
      }
      if (/torrents\/checkcached/.test(u)) {
        const rows = new URL(u).searchParams.get('hash').split(',').map((h) => byHash.get(h)).filter(Boolean);
        return jsonResp({ data: rows.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
      }
      if (/usenet\/checkcached/.test(u)) {
        return filterUsenetCheck(init, [{ hash: libUsenetHash, title: libUsenet.name, size: libUsenet.size }]);
      }
      return jsonResp({ error: `unexpected ${u}` }, 404);
    };

    const cfg = normalizeConfig({
      provider: 'torbox',
      providerKey: `syn-lang-${lang.code}`,
      disableUncached: true,
      preferredLang: [lang.name],
      langFirst: lang.langFirst,
    });
    const first = await getStreams({ type: 'movie', id, cfg, baseUrl: 'https://test.invalid' });
    if (!lang.langFirst) {
      assert.equal(first.length, 3, `${lang.name} langFirst=false initial fast response`);
      await wait(750);
    } else {
      assert.equal(first.length, 5, `${lang.name} langFirst=true waits for both library items`);
    }
    const second = await getStreams({ type: 'movie', id, cfg, baseUrl: 'https://test.invalid' });
    const expectedIds = [...pubRows.map((r) => r.infoHash), libTorrent.hash, libUsenetHash].sort();
    assert.deepEqual(extractStableIds(second), expectedIds, `${lang.name} repeat must recover all 5 stable IDs`);
    assert.equal(db.torrents.listForStremId(id).some((r) => r.infoHash === libTorrent.hash), false);
  }
});

test('P0 slow TorBox library: cache expiry, force bypass, and concurrent multi-account isolation', async (t) => {
  setupCleanState(t);
  const db = getDb();
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const id = 'tt9930301';
  const pubRow = { infoHash: makeHash(0xaa1), title: 'IsoLib.2025.1080p.English.Pub.mkv', size: 1e9, seeders: 10, source: 'Torrentio' };
  const privA = { hash: makeHash(0xaa2), name: 'IsoLib.2025.2160p.German.AcctA.mkv', download_type: 'torrent', size: 2e9 };
  const privB = { hash: makeHash(0xaa3), name: 'IsoLib.2025.2160p.Hindi.AcctB.mkv', download_type: 'torrent', size: 2e9 };
  const byHash = new Map([
    [pubRow.infoHash, pubRow],
    [privA.hash, { infoHash: privA.hash, title: privA.name, size: privA.size }],
    [privB.hash, { infoHash: privB.hash, title: privB.name, size: privB.size }],
  ]);
  db.titles.put(`movie:${id}`, { name: 'IsoLib', year: 2025 });
  db.torrents.saveForStremId(id, [pubRow]);
  db.scrapes.record(id, 1, now);

  let callsA = 0;
  let callsB = 0;
  globalThis.fetch = async (input, init = {}) => {
    const u = String(input);
    const isA = String(init.headers?.authorization || '').includes('acct-a-key');
    if (/downloads\/search/.test(u)) {
      if (isA) callsA++; else callsB++;
      await wait(80);
      return jsonResp({ success: true, data: [isA ? privA : privB] });
    }
    if (/torrents\/checkcached/.test(u)) {
      const allowed = isA ? new Set([pubRow.infoHash, privA.hash]) : new Set([pubRow.infoHash, privB.hash]);
      const rows = new URL(u).searchParams.get('hash').split(',').filter((h) => allowed.has(h)).map((h) => byHash.get(h));
      return jsonResp({ data: rows.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
    }
    return jsonResp({ error: `unexpected ${u}` }, 404);
  };

  const cfgA = normalizeConfig({ provider: 'torbox', providerKey: 'acct-a-key', disableUncached: true, preferredLang: ['german'] });
  const cfgB = normalizeConfig({ provider: 'torbox', providerKey: 'acct-b-key', disableUncached: true, preferredLang: ['hindi'] });

  const [a1, b1] = await Promise.all([
    getStreams({ type: 'movie', id, cfg: cfgA, baseUrl: 'https://test.invalid' }),
    getStreams({ type: 'movie', id, cfg: cfgB, baseUrl: 'https://test.invalid' }),
  ]);
  assert.deepEqual(extractStableIds(a1), [pubRow.infoHash, privA.hash].sort());
  assert.deepEqual(extractStableIds(b1), [pubRow.infoHash, privB.hash].sort());

  // Repeat uses isolated in-memory caches (no new TorBox library calls)
  const [a2, b2] = await Promise.all([
    getStreams({ type: 'movie', id, cfg: cfgA, baseUrl: 'https://test.invalid' }),
    getStreams({ type: 'movie', id, cfg: cfgB, baseUrl: 'https://test.invalid' }),
  ]);
  assert.deepEqual(extractStableIds(a2), [pubRow.infoHash, privA.hash].sort());
  assert.deepEqual(extractStableIds(b2), [pubRow.infoHash, privB.hash].sort());
  assert.equal(callsA, 1);
  assert.equal(callsB, 1);

  // Advance past 5-minute TTL -> cache expires and re-fetches live
  now += 5 * 60_000 + 1000;
  await findTorrents('movie', id, { user: { provider: 'torbox', key: 'acct-a-key', usenetEnabled: true }, db });
  assert.equal(callsA, 2);

  // force=true bypasses active cache
  await findTorrents('movie', id, { user: { provider: 'torbox', key: 'acct-a-key', usenetEnabled: true }, db, force: true });
  assert.equal(callsA, 3);
  assert.equal(db.torrents.listForStremId(id).some((r) => r.infoHash === privA.hash || r.infoHash === privB.hash), false);
});

test('P0 E2E Usenet audio verification: real MKV container inspection via /playback route populates verified labels and enforces security', { skip: !hasFfmpeg() }, async (t) => {
  setupCleanState(t);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'simpletv-usenet-e2e-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const srtPath = path.join(tmpDir, 'subs.srt');
  fs.writeFileSync(srtPath, '1\n00:00:00,200 --> 00:00:01,500\nSubtitle only text\n');
  const dualPath = path.join(tmpDir, 'dual.mkv');
  const unkPath = path.join(tmpDir, 'unk.mkv');
  execFileSync('ffmpeg', [
    '-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x180:rate=10',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-f', 'lavfi', '-i', 'sine=frequency=880:duration=2',
    '-i', srtPath,
    '-map', '0:v:0', '-map', '1:a:0', '-map', '2:a:0', '-map', '3:s:0',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k', '-ar', '16000',
    '-c:s', 'srt',
    '-metadata:s:a:0', 'language=ger',
    '-metadata:s:a:1', 'language=eng',
    '-metadata:s:s:0', 'language=fre',
    dualPath,
  ]);
  execFileSync('ffmpeg', [
    '-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x180:rate=10',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-i', srtPath,
    '-map', '0:v:0', '-map', '1:a:0', '-map', '2:s:0',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k', '-ar', '16000',
    '-c:s', 'srt',
    '-metadata:s:a:0', 'language=und',
    '-metadata:s:s:0', 'language=ger',
    unkPath,
  ]);

  const buffers = {
    dual: fs.readFileSync(dualPath),
    unk: fs.readFileSync(unkPath),
  };
  let readerCalls = 0;
  const mediaServer = http.createServer((req, res) => {
    const buf = req.url?.includes('unk') ? buffers.unk : buffers.dual;
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    const start = m ? Number(m[1]) : 0;
    const end = m && m[2] ? Math.min(Number(m[2]), buf.length - 1) : buf.length - 1;
    const slice = buf.subarray(start, end + 1);
    res.writeHead(m ? 206 : 200, {
      'content-type': 'video/x-matroska',
      'content-length': slice.length,
      ...(m ? { 'content-range': `bytes ${start}-${end}/${buf.length}` } : {}),
    });
    res.end(slice);
  });
  await new Promise((resolve) => mediaServer.listen(0, '127.0.0.1', resolve));
  const addonServer = app.listen(0);
  await new Promise((resolve) => addonServer.once('listening', resolve));
  t.after(() => {
    addonServer.close();
    mediaServer.close();
  });
  const mediaBase = `http://127.0.0.1:${mediaServer.address().port}`;
  const addonBase = `http://127.0.0.1:${addonServer.address().port}`;

  // Test-only bounded range reader (allowedCDN is STILL strictly enforced by inspectTracks).
  _setTrackReader(async (cdnUrl) => {
    readerCalls++;
    const localPath = cdnUrl.pathname.includes('unk') ? '/unk.mkv' : '/dual.mkv';
    const r = await NATIVE_FETCH(`${mediaBase}${localPath}`, {
      headers: { Range: 'bytes=0-262143', 'Accept-Encoding': 'identity' },
    });
    assert.equal(r.status, 206);
    return Buffer.from(await r.arrayBuffer());
  });

  const idDual = 'tt9930401';
  const idUnk = 'tt9930402';
  const idBadCdn = 'tt9930403';
  const nzbDual = { url: 'https://e2e-nzb.invalid/dl/dual', title: 'UsenetDemo.2025.2160p.French.Hindi.Only.NZB.mkv', size: buffers.dual.length };
  const nzbUnk = { url: 'https://e2e-nzb.invalid/dl/unk', title: 'UsenetUnk.2025.1080p.German.NZB.mkv', size: buffers.unk.length };
  const nzbBadCdn = { url: 'https://e2e-nzb.invalid/dl/badcdn', title: 'UsenetBad.2025.1080p.German.NZB.mkv', size: buffers.dual.length };
  nzbDual.hash = md5(nzbDual.url);
  nzbUnk.hash = md5(nzbUnk.url);
  nzbBadCdn.hash = md5(nzbBadCdn.url);

  const byId = new Map([[idDual, nzbDual], [idUnk, nzbUnk], [idBadCdn, nzbBadCdn]]);
  const allNzbs = [nzbDual, nzbUnk, nzbBadCdn];
  const db = getDb();
  db.titles.put(`movie:${idDual}`, { name: 'UsenetDemo', year: 2025 });
  db.titles.put(`movie:${idUnk}`, { name: 'UsenetUnk', year: 2025 });
  db.titles.put(`movie:${idBadCdn}`, { name: 'UsenetBad', year: 2025 });
  for (const sid of [idDual, idUnk, idBadCdn]) {
    db.torrents.saveForStremId(sid, []);
    db.scrapes.record(sid, 0);
  }

  adminSaveIndexers({ newznab: [{ name: 'E2ENzb', url: 'https://e2e-nzb.invalid/api', apiKey: 'syn-key' }] });
  globalThis.fetch = async (input, init) => {
    const u = String(input);
    if (u.startsWith('http://127.0.0.1:')) return NATIVE_FETCH(input, init);
    if (/e2e-nzb\.invalid\/api/.test(u)) {
      const imdb = `tt${new URL(u).searchParams.get('imdbid')}`;
      const it = byId.get(imdb);
      return xmlResp(nzbXml(it ? [it] : []));
    }
    if (/usenet\/checkcached/.test(u)) return filterUsenetCheck(init, allNzbs);
    if (/usenet\/mylist/.test(u)) {
      return jsonResp({
        success: true,
        data: [
          { id: 101, hash: nzbDual.hash, name: nzbDual.title, download_finished: true, files: [{ id: 1, name: nzbDual.title, short_name: nzbDual.title, size: buffers.dual.length }] },
          { id: 102, hash: nzbUnk.hash, name: nzbUnk.title, download_finished: true, files: [{ id: 1, name: nzbUnk.title, short_name: nzbUnk.title, size: buffers.unk.length }] },
          { id: 103, hash: nzbBadCdn.hash, name: nzbBadCdn.title, download_finished: true, files: [{ id: 1, name: nzbBadCdn.title, short_name: nzbBadCdn.title, size: buffers.dual.length }] },
        ],
      });
    }
    if (/usenet\/requestdl/.test(u)) {
      if (u.includes('usenet_id=102')) return jsonResp({ success: true, data: 'https://cdn-eu.tb-cdn.io/dl/unk.mkv' });
      if (u.includes('usenet_id=103')) return jsonResp({ success: true, data: 'https://evil.invalid/dl/dual.mkv' });
      return jsonResp({ success: true, data: 'https://cdn-eu.tb-cdn.io/dl/dual.mkv' });
    }
    if (/downloads\/search/.test(u)) return jsonResp({ success: true, data: [] });
    return jsonResp({ error: `unexpected ${u}` }, 404);
  };

  const cfgObj = { provider: 'torbox', providerKey: 'syn-usenet-e2e-a', disableUncached: true, verifyTracks: true };
  const cfgA = normalizeConfig(cfgObj);
  const { token: tokenA } = createStoredConfig(cfgObj);
  const tagA = accountTag('torbox', cfgObj.providerKey);
  const tagB = accountTag('torbox', 'syn-usenet-e2e-b');
  const cfgB = normalizeConfig({ ...cfgObj, providerKey: 'syn-usenet-e2e-b' });

  // 1. Discover NZB -> initial stream is filename-inferred (NOT verified)
  const beforeDual = await getStreams({ type: 'movie', id: idDual, cfg: cfgA, baseUrl: addonBase, configToken: tokenA });
  assert.equal(beforeDual.length, 1);
  assert.doesNotMatch(beforeDual[0].title, /✓ Verified/);
  assert.match(beforeDual[0].url, new RegExp(`/playback/${tokenA}/${nzbDual.hash}`));

  // 2. HEAD request must NOT trigger inspectTracks or shadow subsequent GET
  const headRes = await NATIVE_FETCH(`${addonBase}/playback/${tokenA}/${nzbDual.hash}?id=${idDual}`, { method: 'HEAD', redirect: 'manual' });
  assert.equal(headRes.status, 302);
  await wait(80);
  assert.equal(readerCalls, 0, 'HEAD /playback must not invoke inspectTracks');
  assert.equal(knownTracks(tagA, nzbDual.hash, 1), undefined);

  // 3. Real GET /playback executes resolveUsenet -> inspectTracks -> readTracks
  const getRes = await NATIVE_FETCH(`${addonBase}/playback/${tokenA}/${nzbDual.hash}?id=${idDual}`, { redirect: 'manual' });
  assert.equal(getRes.status, 302);
  assert.equal(getRes.headers.get('location'), 'https://cdn-eu.tb-cdn.io/dl/dual.mkv');
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline && !knownTracks(tagA, nzbDual.hash, 1)) await wait(25);
  assert.equal(readerCalls, 1);

  // 4. Request SAME content again -> verified container audio labels populated through real pipeline
  const afterDual = await getStreams({ type: 'movie', id: idDual, cfg: cfgA, baseUrl: addonBase, configToken: tokenA });
  assert.equal(afterDual.length, 1);
  const metaLines = afterDual[0].title.split('\n').slice(1).join('\n');
  assert.match(metaLines, /✓ Verified container audio/);
  assert.doesNotMatch(metaLines, /Hindi/i); // misleading filename overridden in audio metadata
  assert.match(metaLines, /Audio tags:\s*german,\s*english/i);
  assert.match(metaLines, /Subtitles:\s*french/i);

  // 5. Account isolation: Account B never sees Account A's verified tracks
  const acctBStreams = await getStreams({ type: 'movie', id: idDual, cfg: cfgB, baseUrl: addonBase });
  assert.equal(knownTracks(tagB, nzbDual.hash, 1), undefined);
  assert.doesNotMatch(acctBStreams[0].title, /✓ Verified/);

  // 6. Unknown audio container with German subtitle -> NEVER marked verified
  const unkPlay = await NATIVE_FETCH(`${addonBase}/playback/${tokenA}/${nzbUnk.hash}?id=${idUnk}`, { redirect: 'manual' });
  assert.equal(unkPlay.status, 302);
  const dl2 = Date.now() + 2000;
  while (Date.now() < dl2 && !knownTracks(tagA, nzbUnk.hash, 1)) await wait(25);
  assert.deepEqual(knownTracks(tagA, nzbUnk.hash, 1), { audio: [], subtitles: ['german'], count: 1, unknown: 1 });
  const afterUnk = await getStreams({ type: 'movie', id: idUnk, cfg: cfgA, baseUrl: addonBase, configToken: tokenA });
  assert.equal(afterUnk.length, 1);
  assert.doesNotMatch(afterUnk[0].title, /✓ Verified/);
  assert.match(afterUnk[0].title, /Unknown audio language/);

  // 7. Non-CDN URL rejected by allowedCDN -> reader never invoked, knownTracks stays undefined
  const callsBeforeBad = readerCalls;
  const badPlay = await NATIVE_FETCH(`${addonBase}/playback/${tokenA}/${nzbBadCdn.hash}?id=${idBadCdn}`, { redirect: 'manual' });
  assert.equal(badPlay.status, 302);
  await wait(100);
  assert.equal(readerCalls, callsBeforeBad, 'non-CDN URL must be blocked by allowedCDN');
  assert.equal(knownTracks(tagA, nzbBadCdn.hash, 1), undefined);
});
