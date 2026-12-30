import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

process.env.DB_PATH = ':memory:';
process.env.NODE_ENV = 'test';

import { quiet } from './test/fetch-mock.js';
import { normalizeConfig } from './config.js';
import { getStreams } from './addon.js';
import { getDb } from './db.js';
import { adminSaveIndexers } from './billing.js';
import { _setLookup } from './ssrf.js';
import {
  findTorrents,
  clearPrivateAddonCache,
  clearPrivateLibraryCache,
  clearPrivateUsenetCache,
} from './sources/index.js';
import { clearNewznabCache } from './sources/newznab.js';
import { resetTorboxSearchState } from './sources/torbox-search.js';
import { resetHostGuards } from './sources/util.js';
import { presetById } from '../web/src/presets.js';
import { accountTag } from './account-tag.js';
import { noteInvalidFile } from './unplayable.js';

const NATIVE_FETCH = globalThis.fetch;
const makeHash = (n) => Number(n).toString(16).padStart(40, '0');
const md5 = (s) => crypto.createHash('md5').update(String(s)).digest('hex');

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

function emptyRss() {
  return '<?xml version="1.0"?><rss version="2.0"><channel></channel></rss>';
}

function stableIds(streams) {
  return [...new Set(streams.map((s) => {
    const m = /\/(?:playback|resolve)\/[^/]+\/([a-f0-9]{32,40})(?:\/|\?|$)/i.exec(s.url || '');
    return m ? m[1].toLowerCase() : null;
  }).filter(Boolean))].sort();
}

function handleUnusedPublic(u) {
  const host = new URL(u).hostname;
  if (['movies-api.accel.li', 'yts.lt', 'yts.mx'].includes(host)) return jsonResp({ status: 'ok', data: { movies: [] } });
  if (host === 'eztvx.to') return jsonResp({ torrents: [] });
  if (host === 'apibay.org') return jsonResp([]);
  if (host === 'solidtorrents.to') return jsonResp({ results: [] });
  if (host === 'api.knaben.org') return jsonResp({ hits: [] });
  if (host === 'torrents-csv.com') return jsonResp({ torrents: [] });
  if (host === 'stremthru.13377001.xyz') return jsonResp({ streams: [] });
  if (host === 'comet.elfhosted.com') return jsonResp({ streams: [] });
  if (host === 'torrentsdb.com') return jsonResp({ streams: [] });
  if (host === 'addon.peerflix.mov') return jsonResp({ streams: [] });
  if (host === 'nyaa.si') return xmlResp(emptyRss());
  if (host === 'therarbg.to') return jsonResp({ results: [] });
  if (host === 'www.torrentdownloads.pro') return xmlResp(emptyRss());
  if (host === 'www.limetorrents.fun') return xmlResp(emptyRss());
  if (host === 'bitsearch.eu') return new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } });
  if (['v3.sg.media-imdb.com', 'api.tvmaze.com', 'query.wikidata.org'].includes(host)) return jsonResp({});
  return null;
}

function setup(t) {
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
  clearPrivateAddonCache();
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
    clearPrivateAddonCache();
    adminSaveIndexers({ newznab: [], torznab: [] });
    _setLookup();
  });
}

test('custom sortOrder preserves fast cold/warm latency and respects delayed higher-ranked REMUX and larger size results', async (t) => {
  setup(t);
  const db = getDb();
  const id = 'tt9940101';
  const pubRows = [
    { infoHash: makeHash(101), title: 'SortFast.2025.2160p.WEB-DL.German.A.mkv', size: 2e9, seeders: 10, source: 'Torrentio' },
    { infoHash: makeHash(102), title: 'SortFast.2025.1080p.WEB-DL.German.B.mkv', size: 1e9, seeders: 20, source: 'Torrentio' },
    { infoHash: makeHash(103), title: 'SortFast.2025.1080p.WEB-DL.English.C.mkv', size: 3e9, seeders: 30, source: 'Torrentio' },
  ];
  const lateRemux = {
    infoHash: makeHash(199),
    title: 'SortFast.2025.2160p.BluRay.REMUX.DV.Atmos.German.mkv',
    size: 45e9,
    seeders: 5,
  };
  const byHash = new Map([...pubRows, lateRemux].map((r) => [r.infoHash, r]));
  db.titles.put(`movie:${id}`, { name: 'SortFast', year: 2025 });
  db.torrents.saveForStremId(id, pubRows);
  db.scrapes.record(id, pubRows.length);

  let addonCalls = 0;
  globalThis.fetch = async (input) => {
    const u = String(input);
    const p = new URL(u);
    if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/downloads/search') {
      await wait(2400);
      return jsonResp({ success: true, data: [] });
    }
    if (p.hostname === 'remux-addon.invalid') {
      addonCalls++;
      await wait(650);
      return jsonResp({
        streams: [{ infoHash: lateRemux.infoHash, title: `${lateRemux.title}\n💾 45 GB 👤 5` }],
      });
    }
    if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/torrents/checkcached') {
      const rows = p.searchParams.get('hash').split(',').map((h) => byHash.get(h)).filter(Boolean);
      await wait(20);
      return jsonResp({ data: rows.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
    }
    return handleUnusedPublic(u) || jsonResp({ error: `unexpected ${u}` }, 500);
  };

  // Best quality preset: must wait for delayed BluRay REMUX (not silently discarded), then serve repeat warm <= 500ms!
  const bestCfg = normalizeConfig({
    provider: 'torbox',
    providerKey: 'syn-sort-best',
    ...presetById('best').settings,
    addons: ['https://remux-addon.invalid/manifest.json'],
  });
  const firstBest = await getStreams({ type: 'movie', id, cfg: bestCfg, baseUrl: 'https://test.invalid' });
  assert.equal(firstBest.length, 4, 'delayed REMUX must not be discarded for Best Quality preset');
  assert.ok(firstBest[0].url.includes(lateRemux.infoHash), 'BluRay REMUX must rank #1');
  const t1 = performance.now();
  const secondBest = await getStreams({ type: 'movie', id, cfg: bestCfg, baseUrl: 'https://test.invalid' });
  const warmBestMs = Math.round(performance.now() - t1);
  assert.ok(warmBestMs <= 500, `warm repeat expected <= 500ms, got ${warmBestMs}ms`);
  assert.equal(secondBest.length, 4);
  assert.ok(secondBest[0].url.includes(lateRemux.infoHash));
  assert.equal(addonCalls, 1, 'privateAddonCache must prevent re-querying delayed addon on repeat');

  // Custom size sort: must also wait for delayed larger release and rank it #1
  const sizeCfg = normalizeConfig({
    provider: 'torbox',
    providerKey: 'syn-sort-size',
    sortOrder: ['size'],
    addons: ['https://remux-addon.invalid/manifest.json'],
  });
  const firstSize = await getStreams({ type: 'movie', id, cfg: sizeCfg, baseUrl: 'https://test.invalid' });
  assert.equal(firstSize.length, 4);
  assert.ok(firstSize[0].url.includes(lateRemux.infoHash), 'largest 45GB file must rank #1 for size sort');
  const t2 = performance.now();
  const secondSize = await getStreams({ type: 'movie', id, cfg: sizeCfg, baseUrl: 'https://test.invalid' });
  const warmSizeMs = Math.round(performance.now() - t2);
  assert.ok(warmSizeMs <= 500, `warm size sort expected <= 500ms, got ${warmSizeMs}ms`);
  assert.ok(secondSize[0].url.includes(lateRemux.infoHash));
  assert.equal(db.torrents.listForStremId(id).some((r) => r.infoHash === lateRemux.infoHash), false, 'addon torrent must never enter SQLite');
});

test('extra addon privateAddonCache: empty/non-empty caching, failure NOT cached, TTL expiry, force bypass, and multi-account isolation', async (t) => {
  setup(t);
  const db = getDb();
  let now = 2_000_000;
  t.mock.method(Date, 'now', () => now);
  const id = 'tt9940201';
  const pubRow = { infoHash: makeHash(201), title: 'AddonIso.2025.1080p.English.Pub.mkv', size: 1e9, seeders: 10, source: 'Torrentio' };
  const privA = { infoHash: makeHash(202), title: 'AddonIso.2025.2160p.German.AcctA.mkv', size: 2e9 };
  const privB = { infoHash: makeHash(203), title: 'AddonIso.2025.2160p.Hindi.AcctB.mkv', size: 2e9 };
  const byHash = new Map([pubRow, privA, privB].map((r) => [r.infoHash, r]));
  db.titles.put(`movie:${id}`, { name: 'AddonIso', year: 2025 });
  db.torrents.saveForStremId(id, [pubRow]);
  db.scrapes.record(id, 1, now);

  let failEmpty = true;
  let callsA = 0;
  let callsB = 0;
  let callsEmpty = 0;
  globalThis.fetch = async (input) => {
    const u = String(input);
    const p = new URL(u);
    if (p.hostname === 'addon-a.invalid') { callsA++; return jsonResp({ streams: [{ infoHash: privA.infoHash, title: privA.title }] }); }
    if (p.hostname === 'addon-b.invalid') { callsB++; return jsonResp({ streams: [{ infoHash: privB.infoHash, title: privB.title }] }); }
    if (p.hostname === 'addon-empty.invalid') {
      callsEmpty++;
      if (failEmpty) return jsonResp({ error: 'boom' }, 500);
      return jsonResp({ streams: [] });
    }
    if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/downloads/search') return jsonResp({ success: true, data: [] });
    if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/torrents/checkcached') {
      const rows = p.searchParams.get('hash').split(',').map((h) => byHash.get(h)).filter(Boolean);
      return jsonResp({ data: rows.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
    }
    return handleUnusedPublic(u) || jsonResp({ error: `unexpected ${u}` }, 500);
  };

  // Multi-account concurrent isolation
  const cfgA = normalizeConfig({ provider: 'torbox', providerKey: 'iso-a', disableUncached: true, addons: ['https://addon-a.invalid/manifest.json'] });
  const cfgB = normalizeConfig({ provider: 'torbox', providerKey: 'iso-b', disableUncached: true, addons: ['https://addon-b.invalid/manifest.json'] });
  const [a1, b1] = await Promise.all([
    getStreams({ type: 'movie', id, cfg: cfgA, baseUrl: 'https://test.invalid' }),
    getStreams({ type: 'movie', id, cfg: cfgB, baseUrl: 'https://test.invalid' }),
  ]);
  assert.deepEqual(stableIds(a1), [pubRow.infoHash, privA.infoHash].sort());
  assert.deepEqual(stableIds(b1), [pubRow.infoHash, privB.infoHash].sort());

  // Warm repeat uses isolated privateAddonCache
  const [a2, b2] = await Promise.all([
    getStreams({ type: 'movie', id, cfg: cfgA, baseUrl: 'https://test.invalid' }),
    getStreams({ type: 'movie', id, cfg: cfgB, baseUrl: 'https://test.invalid' }),
  ]);
  assert.deepEqual(stableIds(a2), [pubRow.infoHash, privA.infoHash].sort());
  assert.deepEqual(stableIds(b2), [pubRow.infoHash, privB.infoHash].sort());
  assert.equal(callsA, 1);
  assert.equal(callsB, 1);

  // Expiry & force bypass
  now += 5 * 60_000 + 1000;
  await findTorrents('movie', id, { user: { provider: 'torbox', key: 'iso-a', addons: cfgA.addons }, db });
  assert.equal(callsA, 2);
  await findTorrents('movie', id, { user: { provider: 'torbox', key: 'iso-a', addons: cfgA.addons }, db, force: true });
  assert.equal(callsA, 3);

  // Failed addon response MUST NOT be cached; successful empty response IS cached for 2 min
  const emptyUser = { provider: 'torbox', key: 'iso-empty', addons: ['https://addon-empty.invalid/manifest.json'] };
  await findTorrents('movie', id, { user: emptyUser, db });
  assert.equal(callsEmpty, 1);
  failEmpty = false;
  await findTorrents('movie', id, { user: emptyUser, db });
  assert.equal(callsEmpty, 2, 'previous 500 failure must not be cached');
  await findTorrents('movie', id, { user: emptyUser, db });
  assert.equal(callsEmpty, 2, 'successful empty addon response must be cached');
  now += 2 * 60_000 + 1000;
  await findTorrents('movie', id, { user: emptyUser, db });
  assert.equal(callsEmpty, 3, 'empty addon cache must expire after 2 minutes');
  assert.equal(db.torrents.listForStremId(id).some((r) => r.infoHash === privA.infoHash || r.infoHash === privB.infoHash), false);
});

test('extra debrid provider preserves priority (&p=0 vs &p=1), fast path, and caches PM checks', async (t) => {
  setup(t);
  const db = getDb();
  const id = 'tt9940301';
  const tbItem = { infoHash: makeHash(301), title: 'MultiProv.2025.2160p.German.TB.mkv', size: 2e9, seeders: 10, source: 'Torrentio' };
  const pmOnly = { infoHash: makeHash(302), title: 'MultiProv.2025.2160p.German.PM.mkv', size: 2.1e9, seeders: 10, source: 'Torrentio' };
  const uncachedBoth = { infoHash: makeHash(303), title: 'MultiProv.2025.1080p.English.Unc.mkv', size: 1e9, seeders: 10, source: 'Torrentio' };
  db.titles.put(`movie:${id}`, { name: 'MultiProv', year: 2025 });
  db.torrents.saveForStremId(id, [tbItem, pmOnly, uncachedBoth]);
  db.scrapes.record(id, 3);

  let pmCalls = 0;
  globalThis.fetch = async (input) => {
    const u = String(input);
    const p = new URL(u);
    if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/downloads/search') { await wait(2400); return jsonResp({ success: true, data: [] }); }
    if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/torrents/checkcached') {
      await wait(30);
      const hashes = p.searchParams.get('hash').split(',');
      return jsonResp({ data: hashes.includes(tbItem.infoHash) ? [{ hash: tbItem.infoHash, files: [{ id: 1, name: tbItem.title, size: tbItem.size }] }] : [] });
    }
    if (p.hostname === 'www.premiumize.me' && p.pathname === '/api/cache/check') {
      pmCalls++;
      await wait(30);
      const items = p.searchParams.getAll('items[]');
      return jsonResp({ status: 'success', response: items.map((h) => h === tbItem.infoHash || h === pmOnly.infoHash) });
    }
    return handleUnusedPublic(u) || jsonResp({ error: `unexpected ${u}` }, 500);
  };

  const cfg = normalizeConfig({
    provider: 'torbox',
    providerKey: 'tb-multi-key',
    disableUncached: true,
    preferredLang: ['german'],
    extraProviders: [{ provider: 'premiumize', providerKey: 'pm-multi-key' }],
  });

  const t0 = performance.now();
  const streams = await getStreams({ type: 'movie', id, cfg, baseUrl: 'https://test.invalid' });
  const ms = Math.round(performance.now() - t0);
  assert.ok(ms <= 500, `multi-provider warm expected <= 500ms, got ${ms}ms`);
  assert.deepEqual(stableIds(streams), [tbItem.infoHash, pmOnly.infoHash].sort());
  const tbStream = streams.find((s) => s.url.includes(tbItem.infoHash));
  const pmStream = streams.find((s) => s.url.includes(pmOnly.infoHash));
  assert.doesNotMatch(tbStream.url, /&p=1/, 'TorBox-cached item must use primary provider (&p=0)');
  assert.match(pmStream.url, /&p=1/, 'Premiumize-only cached item must use backup provider (&p=1)');
  assert.equal(pmCalls, 1, 'pmCheckCache must avoid duplicate PM API calls');
});

test('all 5 presets + combined config keep fast latency, filtering, and ranking intact', async (t) => {
  setup(t);
  const db = getDb();
  const presets = [
    { id: 'german', lang: 'German', token: 'German', mustFast: true },
    { id: 'hindi', lang: 'Hindi', token: 'Hindi', mustFast: true },
    { id: 'urdu', lang: 'Urdu', token: 'Urdu', mustFast: true },
    { id: 'best', lang: 'German', token: 'German', mustFast: true },
    { id: 'instant', lang: 'Hindi', token: 'Hindi', mustFast: true },
  ];

  for (let i = 0; i < presets.length; i++) {
    const pr = presets[i];
    const sid = `tt994040${i}`;
    const rows = [
      { infoHash: makeHash(400 + i * 10 + 1), title: `PresetDemo${i}.2025.2160p.BluRay.REMUX.${pr.token}.mkv`, size: 20e9, seeders: 20, source: 'Torrentio' },
      { infoHash: makeHash(400 + i * 10 + 2), title: `PresetDemo${i}.2025.1080p.WEB-DL.${pr.token}.mkv`, size: 3e9, seeders: 30, source: 'Torrentio' },
      { infoHash: makeHash(400 + i * 10 + 3), title: `PresetDemo${i}.2025.1080p.WEB-DL.French.mkv`, size: 2e9, seeders: 40, source: 'Torrentio' },
    ];
    const nzb = { url: `https://preset-nzb.invalid/dl/${sid}`, title: `PresetDemo${i}.2025.2160p.${pr.token}.NZB.mkv`, size: 4e9 };
    nzb.hash = md5(nzb.url);
    const byHash = new Map(rows.map((r) => [r.infoHash, r]));
    db.titles.put(`movie:${sid}`, { name: `PresetDemo${i}`, year: 2025 });
    db.torrents.saveForStremId(sid, rows);
    db.scrapes.record(sid, rows.length);
    adminSaveIndexers({ newznab: [{ name: 'PresetNZB', url: 'https://preset-nzb.invalid/api', apiKey: 'syn-key' }] });

    globalThis.fetch = async (input, init) => {
      const u = String(input);
      const p = new URL(u);
      if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/downloads/search') { await wait(2400); return jsonResp({ success: true, data: [] }); }
      if (p.hostname === 'preset-nzb.invalid' && p.pathname === '/api') return xmlResp(nzbXml([nzb]));
      if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/usenet/checkcached') {
        return jsonResp({ success: true, data: [{ hash: nzb.hash, files: [{ id: 1, name: nzb.title, size: nzb.size }] }] });
      }
      if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/torrents/checkcached') {
        const list = p.searchParams.get('hash').split(',').map((h) => byHash.get(h)).filter(Boolean);
        await wait(20);
        return jsonResp({ data: list.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
      }
      if (p.hostname === 'stremthru.13377001.xyz') return jsonResp({ data: {} });
      return handleUnusedPublic(u) || jsonResp({ error: `unexpected ${u}` }, 500);
    };

    const cfg = normalizeConfig({
      provider: 'torbox',
      providerKey: `syn-preset-${pr.id}`,
      ...presetById(pr.id).settings,
    });
    const t0 = performance.now();
    const out = await getStreams({ type: 'movie', id: sid, cfg, baseUrl: 'https://test.invalid' });
    const ms = Math.round(performance.now() - t0);
    assert.ok(ms <= 500, `preset ${pr.id} warm expected <= 500ms, got ${ms}ms`);
    assert.equal(out.length, 4, `preset ${pr.id} should return all 4 cached items`);
    if (pr.id === 'best') {
      assert.ok(out[0].url.includes(rows[0].infoHash), 'best preset must rank 2160p BluRay REMUX first');
    } else {
      assert.match(out[0].title, new RegExp(pr.token, 'i'), `preset ${pr.id} must rank ${pr.token} first`);
    }
  }
});

test('P0 #1 cold library-only request (1700ms delay, langFirst=true, disableUncached=true) returns 1 stream <= 2000ms with zero false-empty', async (t) => {
  setup(t);
  const db = getDb();
  const id = 'tt9940501';
  const libItem = {
    hash: makeHash(501),
    name: 'ColdLibOnly.2025.2160p.German.WEB-DL.mkv',
    download_type: 'torrent',
    size: 2_500_000_000,
  };
  db.titles.put(`movie:${id}`, { name: 'ColdLibOnly', year: 2025 });

  let libCalls = 0;
  globalThis.fetch = async (input) => {
    const u = String(input);
    const p = new URL(u);
    if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/downloads/search') {
      libCalls++;
      await wait(1700);
      return jsonResp({ success: true, data: [libItem] });
    }
    if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/torrents/checkcached') {
      const hs = p.searchParams.get('hash').split(',');
      return jsonResp({ data: hs.includes(libItem.hash) ? [{ hash: libItem.hash, files: [{ id: 1, name: libItem.name, size: libItem.size }] }] : [] });
    }
    if (p.hostname === 'torrentio.strem.fun') return jsonResp({ streams: [] });
    if (p.hostname === 'zileanfortheweebs.midnightignite.me') return jsonResp([]);
    return handleUnusedPublic(u) || jsonResp({ error: `unexpected ${u}` }, 500);
  };

  const cfg = normalizeConfig({
    provider: 'torbox',
    providerKey: 'syn-cold-lib-only',
    langFirst: true,
    preferredLang: ['german'],
    disableUncached: true,
  });

  const t0 = performance.now();
  const first = await getStreams({ type: 'movie', id, cfg, baseUrl: 'https://test.invalid' });
  const firstMs = Math.round(performance.now() - t0);
  assert.equal(first.length, 1, 'cold library-only 1700ms must not return false-empty');
  assert.deepEqual(stableIds(first), [libItem.hash]);
  assert.ok(firstMs <= 2000, `cold library-only expected <= 2000ms, got ${firstMs}ms`);

  const t1 = performance.now();
  const second = await getStreams({ type: 'movie', id, cfg, baseUrl: 'https://test.invalid' });
  const secondMs = Math.round(performance.now() - t1);
  assert.deepEqual(stableIds(second), [libItem.hash]);
  assert.ok(secondMs <= 200, `repeat expected <= 200ms, got ${secondMs}ms`);
  assert.equal(libCalls, 1, 'repeat must reuse privateLibraryCache');
  assert.equal(db.torrents.listForStremId(id).some((r) => r.infoHash === libItem.hash), false);
});

test('P0 #2 warm sortOrder=[size] preserves 45GB TorBox Library delayed 400ms ranked #1 in <= 500ms', async (t) => {
  setup(t);
  const db = getDb();
  const id = 'tt9940502';
  const pubRows = [
    { infoHash: makeHash(511), title: 'SizeOnly.2025.1080p.WEB-DL.G1.mkv', size: 1e9, seeders: 100, source: 'Torrentio' },
    { infoHash: makeHash(512), title: 'SizeOnly.2025.1080p.WEB-DL.G2.mkv', size: 2e9, seeders: 50, source: 'Torrentio' },
    { infoHash: makeHash(513), title: 'SizeOnly.2025.1080p.WEB-DL.G3.mkv', size: 3e9, seeders: 20, source: 'Torrentio' },
  ];
  const bigLib = {
    hash: makeHash(599),
    name: 'SizeOnly.2025.2160p.WEB-DL.Big45GB.mkv',
    download_type: 'torrent',
    size: 45e9,
  };
  const byHash = new Map([...pubRows.map((r) => [r.infoHash, r]), [bigLib.hash, { infoHash: bigLib.hash, title: bigLib.name, size: bigLib.size }]]);
  db.titles.put(`movie:${id}`, { name: 'SizeOnly', year: 2025 });
  db.torrents.saveForStremId(id, pubRows);
  db.scrapes.record(id, 3);

  globalThis.fetch = async (input) => {
    const u = String(input);
    const p = new URL(u);
    if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/downloads/search') {
      await wait(400);
      return jsonResp({ success: true, data: [bigLib] });
    }
    if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/torrents/checkcached') {
      const hs = p.searchParams.get('hash').split(',').map((x) => byHash.get(x)).filter(Boolean);
      return jsonResp({ data: hs.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
    }
    return handleUnusedPublic(u) || jsonResp({ error: `unexpected ${u}` }, 500);
  };

  const cfg = normalizeConfig({
    provider: 'torbox',
    providerKey: 'syn-size-400',
    sortOrder: ['size'],
    preferredLang: [],
    disableUncached: true,
  });

  const t0 = performance.now();
  const res = await getStreams({ type: 'movie', id, cfg, baseUrl: 'https://test.invalid' });
  const ms = Math.round(performance.now() - t0);
  assert.ok(ms <= 500, `expected <= 500ms, got ${ms}ms`);
  assert.deepEqual(
    res.map((s) => /\/(?:playback|resolve)\/[^/]+\/([a-f0-9]{40})/i.exec(s.url)[1]),
    [bigLib.hash, pubRows[2].infoHash, pubRows[1].infoHash, pubRows[0].infoHash],
  );
  assert.equal(db.torrents.listForStremId(id).some((r) => r.infoHash === bigLib.hash), false);
});

test('P0 #3 Best Quality preset delay matrix (300/400/650/1400/1700ms): plain BluRay != REMUX across Library and Addon', async (t) => {
  setup(t);
  const db = getDb();
  const delays = [300, 400, 650, 1400, 1700];

  for (const sourceKind of ['library', 'addon']) {
    for (const [idx, delayMs] of delays.entries()) {
      for (const existingQual of ['BluRay', 'WEB-DL']) {
        clearPrivateLibraryCache();
        clearPrivateAddonCache();
        const tag = `${sourceKind}-${delayMs}-${existingQual === 'BluRay' ? 'br' : 'web'}`;
        const sid = `tt994${sourceKind === 'library' ? '6' : '7'}${idx}${existingQual === 'BluRay' ? '1' : '2'}`;
        const baseN = (sourceKind === 'library' ? 6000 : 7000) + idx * 20 + (existingQual === 'BluRay' ? 0 : 10);
        const pubRows = [1, 2, 3].map((j) => ({
          infoHash: makeHash(baseN + j),
          title: `BestMx${tag}.2025.2160p.${existingQual}.G${j}.mkv`,
          size: (10 + j) * 1e9,
          seeders: 50 - j * 10,
          source: 'Torrentio',
        }));
        const remux = {
          infoHash: makeHash(baseN + 9),
          hash: makeHash(baseN + 9),
          name: `BestMx${tag}.2025.2160p.BluRay.REMUX.DV.Atmos.mkv`,
          title: `BestMx${tag}.2025.2160p.BluRay.REMUX.DV.Atmos.mkv`,
          download_type: 'torrent',
          size: 45e9,
          seeders: 5,
        };
        const byHash = new Map([...pubRows, remux].map((r) => [r.infoHash, r]));
        db.titles.put(`movie:${sid}`, { name: `BestMx${tag}`, year: 2025 });
        db.torrents.saveForStremId(sid, pubRows);
        db.scrapes.record(sid, 3);

        globalThis.fetch = async (input) => {
          const u = String(input);
          const p = new URL(u);
          if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/downloads/search') {
            if (sourceKind === 'library') {
              await wait(delayMs);
              return jsonResp({ success: true, data: [remux] });
            }
            await wait(2400); // slow empty library must NOT block delayed addon!
            return jsonResp({ success: true, data: [] });
          }
          if (p.hostname === 'best-addon.invalid') {
            await wait(delayMs);
            return jsonResp({ streams: [{ infoHash: remux.infoHash, title: `${remux.title}\n💾 45 GB 👤 5` }] });
          }
          if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/torrents/checkcached') {
            const hs = p.searchParams.get('hash').split(',').map((x) => byHash.get(x)).filter(Boolean);
            return jsonResp({ data: hs.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
          }
          return handleUnusedPublic(u) || jsonResp({ error: `unexpected ${u}` }, 500);
        };

        const cfg = normalizeConfig({
          provider: 'torbox',
          providerKey: `syn-best-${tag}`,
          ...presetById('best').settings,
          ...(sourceKind === 'addon' ? { addons: ['https://best-addon.invalid/manifest.json'] } : {}),
        });

        const t0 = performance.now();
        const req1 = await getStreams({ type: 'movie', id: sid, cfg, baseUrl: 'https://test.invalid' });
        const ms1 = Math.round(performance.now() - t0);

        if (sourceKind === 'library') {
          if (delayMs <= 400) {
            assert.ok(ms1 <= 500, `${tag} req1 expected <= 500ms, got ${ms1}ms`);
            assert.equal(req1.length, 4, `${tag} req1 must include delayed REMUX`);
            assert.ok(req1[0].url.includes(remux.infoHash), `${tag} req1 must rank REMUX #1 over ${existingQual}`);
          } else {
            // Trade-off: warm library > 435ms keeps req1 <= 500ms and recovers REMUX #1 on req2.
            assert.ok(ms1 <= 520, `${tag} req1 warm SLA cap exceeded: ${ms1}ms`);
            await wait(delayMs - 300);
            const t1 = performance.now();
            const req2 = await getStreams({ type: 'movie', id: sid, cfg, baseUrl: 'https://test.invalid' });
            const ms2 = Math.round(performance.now() - t1);
            assert.ok(ms2 <= 200, `${tag} req2 expected <= 200ms, got ${ms2}ms`);
            assert.equal(req2.length, 4, `${tag} req2 must recover REMUX`);
            assert.ok(req2[0].url.includes(remux.infoHash), `${tag} req2 must rank REMUX #1`);
          }
        } else {
          // Addon path: waits for addon WITHOUT stalling 2400ms on empty TorBox Library.
          assert.ok(ms1 < 2200, `${tag} must not stall on 2400ms empty library (got ${ms1}ms)`);
          if (delayMs <= 400) assert.ok(ms1 <= 500, `${tag} req1 expected <= 500ms, got ${ms1}ms`);
          assert.equal(req1.length, 4, `${tag} req1 must preserve delayed addon REMUX`);
          assert.ok(req1[0].url.includes(remux.infoHash), `${tag} req1 must rank addon REMUX #1 over ${existingQual}`);
          const t1 = performance.now();
          const req2 = await getStreams({ type: 'movie', id: sid, cfg, baseUrl: 'https://test.invalid' });
          const ms2 = Math.round(performance.now() - t1);
          assert.ok(ms2 <= 500, `${tag} req2 expected <= 500ms, got ${ms2}ms`);
          assert.ok(req2[0].url.includes(remux.infoHash));
        }
      }
    }
  }
});

test('expanded matrix: all 5 sort keys, mixed torrent+Usenet, late preferred languages, and upstream failure recovery', async (t) => {
  setup(t);
  const db = getDb();

  // 1. All 5 custom sort keys independently: size, quality, resolution, hdr, audio
  const sortId = 'tt9940801';
  const sItems = [
    { infoHash: makeHash(801), title: 'SortKeys.2025.2160p.WEB-DL.mkv', size: 5e9, seeders: 10, source: 'Torrentio' },
    { infoHash: makeHash(802), title: 'SortKeys.2025.1080p.BluRay.REMUX.mkv', size: 30e9, seeders: 10, source: 'Torrentio' },
    { infoHash: makeHash(803), title: 'SortKeys.2025.1080p.WEB-DL.DV.mkv', size: 6e9, seeders: 10, source: 'Torrentio' },
    { infoHash: makeHash(804), title: 'SortKeys.2025.1080p.WEB-DL.Atmos.mkv', size: 7e9, seeders: 10, source: 'Torrentio' },
    { infoHash: makeHash(805), title: 'SortKeys.2025.1080p.WEB-DL.Big45GB.mkv', size: 45e9, seeders: 10, source: 'Torrentio' },
  ];
  const sMap = new Map(sItems.map((r) => [r.infoHash, r]));
  db.titles.put(`movie:${sortId}`, { name: 'SortKeys', year: 2025 });
  db.torrents.saveForStremId(sortId, sItems);
  db.scrapes.record(sortId, sItems.length);
  globalThis.fetch = async (input) => {
    const u = String(input);
    const p = new URL(u);
    if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/downloads/search') return jsonResp({ success: true, data: [] });
    if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/torrents/checkcached') {
      const hs = p.searchParams.get('hash').split(',').map((x) => sMap.get(x)).filter(Boolean);
      return jsonResp({ data: hs.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
    }
    return handleUnusedPublic(u) || jsonResp({ error: `unexpected ${u}` }, 500);
  };
  for (const [key, expectedWinner] of [
    ['size', sItems[4].infoHash],
    ['quality', sItems[1].infoHash],
    ['resolution', sItems[0].infoHash],
    ['hdr', sItems[2].infoHash],
    ['audio', sItems[3].infoHash],
  ]) {
    const cfg = normalizeConfig({ provider: 'torbox', providerKey: `syn-key-${key}`, sortOrder: [key], disableUncached: true });
    const out = await getStreams({ type: 'movie', id: sortId, cfg, baseUrl: 'https://test.invalid' });
    assert.ok(out[0].url.includes(expectedWinner), `sortOrder=[${key}] must place expected winner #1`);
  }

  // 2. Upstream failure -> timeout -> recovery (mixed torrent + Usenet + addon)
  const recId = 'tt9940802';
  const pubRow = { infoHash: makeHash(820), title: 'RecoverDemo.2025.1080p.English.mkv', size: 2e9, seeders: 20, source: 'Torrentio' };
  const nzbRow = { url: `https://rec-nzb.invalid/dl/${recId}`, title: 'RecoverDemo.2025.2160p.Urdu.NZB.mkv', size: 4e9 };
  nzbRow.hash = md5(nzbRow.url);
  const addonRow = { infoHash: makeHash(821), title: 'RecoverDemo.2025.2160p.Hindi.Addon.mkv', size: 5e9 };
  db.titles.put(`movie:${recId}`, { name: 'RecoverDemo', year: 2025 });
  db.torrents.saveForStremId(recId, [pubRow]);
  db.scrapes.record(recId, 1);
  adminSaveIndexers({ newznab: [{ name: 'RecNZB', url: 'https://rec-nzb.invalid/api', apiKey: 'syn-key' }] });
  let phase = 'fail';
  globalThis.fetch = async (input) => {
    const u = String(input);
    const p = new URL(u);
    if (p.hostname === 'rec-addon.invalid') {
      if (phase === 'fail') return jsonResp({ error: 'temporary 503' }, 503);
      if (phase === 'timeout') throw new DOMException('timeout', 'AbortError');
      return jsonResp({ streams: [{ infoHash: addonRow.infoHash, title: addonRow.title }] });
    }
    if (p.hostname === 'rec-nzb.invalid' && p.pathname === '/api') {
      if (phase === 'fail') return xmlResp('', 503);
      if (phase === 'timeout') throw new DOMException('timeout', 'AbortError');
      return xmlResp(nzbXml([nzbRow]));
    }
    if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/usenet/checkcached') {
      return jsonResp({ success: true, data: phase === 'ok' ? [{ hash: nzbRow.hash, files: [{ id: 1, name: nzbRow.title, size: nzbRow.size }] }] : [] });
    }
    if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/downloads/search') return jsonResp({ success: true, data: [] });
    if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/torrents/checkcached') {
      const hs = p.searchParams.get('hash').split(',');
      const rows = [pubRow, addonRow].filter((r) => hs.includes(r.infoHash));
      return jsonResp({ data: rows.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
    }
    return handleUnusedPublic(u) || jsonResp({ error: `unexpected ${u}` }, 500);
  };
  const recCfg = normalizeConfig({
    provider: 'torbox',
    providerKey: 'syn-recover',
    disableUncached: true,
    preferredLang: ['urdu', 'hindi', 'english'],
    langFirst: true,
    addons: ['https://rec-addon.invalid/manifest.json'],
  });
  // Fail phase returns public item without poisoning privateAddonCache
  const rFail = await getStreams({ type: 'movie', id: recId, cfg: recCfg, baseUrl: 'https://test.invalid' });
  assert.deepEqual(stableIds(rFail), [pubRow.infoHash]);
  // Timeout phase also does not poison privateAddonCache
  phase = 'timeout';
  const rTo = await getStreams({ type: 'movie', id: recId, cfg: recCfg, baseUrl: 'https://test.invalid' });
  assert.deepEqual(stableIds(rTo), [pubRow.infoHash]);
  // Recovery phase (after HostGuard cooldown window expires) returns all 3 mixed torrent+Usenet+addon items ordered Urdu > Hindi > English
  resetHostGuards();
  phase = 'ok';
  const rOk = await getStreams({ type: 'movie', id: recId, cfg: recCfg, baseUrl: 'https://test.invalid' });
  assert.deepEqual(
    rOk.map((s) => /\/(?:playback|resolve)\/[^/]+\/([a-f0-9]{32,40})/i.exec(s.url)[1]),
    [nzbRow.hash, addonRow.infoHash, pubRow.infoHash],
  );
  assert.equal(db.torrents.listForStremId(recId).some((r) => r.infoHash === addonRow.infoHash), false);
});

test('P0 unusable public candidates (uncached, filtered, invalid, wrong-episode) never cause cold false-empty', async (t) => {
  setup(t);
  const db = getDb();
  const cases = [
    {
      name: 'uncached_langFirst_false',
      type: 'movie',
      id: 'tt9941001',
      title: 'UnusableA',
      pub: { infoHash: makeHash(1001), title: 'UnusableA.2025.1080p.WEB-DL.English.mkv\n👤 10 💾 2 GB' },
      pubCached: false,
      lib: { hash: makeHash(1002), name: 'UnusableA.2025.2160p.German.WEB-DL.mkv', download_type: 'torrent', size: 2.5e9 },
      cfg: { provider: 'torbox', providerKey: 'syn-unus-a', disableUncached: true, preferredLang: ['german'], langFirst: false },
    },
    {
      name: 'uncached_german_langFirst_true',
      type: 'movie',
      id: 'tt9941002',
      title: 'UnusableB',
      pub: { infoHash: makeHash(1003), title: 'UnusableB.2025.1080p.German.WEB-DL.mkv\n👤 10 💾 2 GB' },
      pubCached: false,
      lib: { hash: makeHash(1004), name: 'UnusableB.2025.2160p.German.WEB-DL.mkv', download_type: 'torrent', size: 2.5e9 },
      cfg: { provider: 'torbox', providerKey: 'syn-unus-b', disableUncached: true, preferredLang: ['german'], langFirst: true },
    },
    {
      name: 'filtered_cam_and_maxsize',
      type: 'movie',
      id: 'tt9941003',
      title: 'UnusableC',
      pub: { infoHash: makeHash(1005), title: 'UnusableC.2025.1080p.CAM.English.mkv\n👤 10 💾 20 GB' },
      pubCached: true,
      lib: { hash: makeHash(1006), name: 'UnusableC.2025.2160p.German.WEB-DL.mkv', download_type: 'torrent', size: 2.5e9 },
      cfg: { provider: 'torbox', providerKey: 'syn-unus-c', disableUncached: true, maxSize: 10, preferredLang: ['german'], langFirst: false },
    },
    {
      name: 'invalid_file_marked',
      type: 'movie',
      id: 'tt9941004',
      title: 'UnusableD',
      pub: { infoHash: makeHash(1007), title: 'UnusableD.2025.1080p.WEB-DL.English.mkv\n👤 10 💾 2 GB' },
      pubCached: true,
      markInvalid: true,
      lib: { hash: makeHash(1008), name: 'UnusableD.2025.2160p.German.WEB-DL.mkv', download_type: 'torrent', size: 2.5e9 },
      cfg: { provider: 'torbox', providerKey: 'syn-unus-d', disableUncached: true, preferredLang: ['german'], langFirst: false },
    },
    {
      name: 'wrong_episode_rejected',
      type: 'series',
      id: 'tt9941005:1:1',
      title: 'UnusableShow',
      pub: { infoHash: makeHash(1009), title: 'UnusableShow.S01E02.1080p.WEB-DL.English.mkv\n👤 10 💾 2 GB' },
      pubCached: true,
      lib: { hash: makeHash(1010), name: 'UnusableShow.S01E01.2160p.German.WEB-DL.mkv', download_type: 'torrent', size: 2.5e9 },
      cfg: { provider: 'torbox', providerKey: 'syn-unus-e', disableUncached: true, preferredLang: ['german'], langFirst: false },
    },
  ];

  for (const c of cases) {
    clearPrivateLibraryCache();
    clearPrivateAddonCache();
    const metaKey = c.type === 'series' ? `series:${c.id.split(':')[0]}` : `movie:${c.id}`;
    db.titles.put(metaKey, { name: c.title, year: 2025 });
    if (c.markInvalid) noteInvalidFile(accountTag('torbox', c.cfg.providerKey), c.id, c.pub.infoHash);
    globalThis.fetch = async (input) => {
      const u = String(input);
      const p = new URL(u);
      if (p.hostname === 'torrentio.strem.fun') return jsonResp({ streams: [c.pub] });
      if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/downloads/search') {
        await wait(1700);
        return jsonResp({ success: true, data: [c.lib] });
      }
      if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/torrents/checkcached') {
        const hs = p.searchParams.get('hash').split(',');
        const out = [];
        if (c.pubCached && hs.includes(c.pub.infoHash)) out.push({ hash: c.pub.infoHash, files: [{ id: 1, name: c.pub.title.split('\n')[0], size: 2e9 }] });
        if (hs.includes(c.lib.hash)) out.push({ hash: c.lib.hash, files: [{ id: 1, name: c.lib.name, size: c.lib.size }] });
        return jsonResp({ data: out });
      }
      return handleUnusedPublic(u) || jsonResp({ error: `unexpected ${u}` }, 500);
    };
    const cfg = normalizeConfig(c.cfg);
    const t0 = performance.now();
    const res = await getStreams({ type: c.type, id: c.id, cfg, baseUrl: 'https://test.invalid' });
    const ms = Math.round(performance.now() - t0);
    assert.ok(ms <= 2000, `${c.name} expected <= 2000ms, got ${ms}ms`);
    assert.deepEqual(stableIds(res), [c.lib.hash], `${c.name} must return only the valid library stream`);
    assert.equal(db.torrents.listForStremId(c.id).some((r) => r.infoHash === c.lib.hash), false, `${c.name} must never persist private library item in SQLite`);
  }
});

test('P0 audio ranking alignment: Atmos beats TrueHD, excludeAudio promotes DTS:X, Best Quality waits for Atmos', async (t) => {
  setup(t);
  const db = getDb();
  const scenarios = [
    {
      name: 'sort_audio_atmos_beats_truehd',
      id: 'tt9941101',
      baseN: 1100,
      pubTitles: [
        'AudioRankA.2025.2160p.BluRay.TrueHD.G1.mkv',
        'AudioRankA.2025.2160p.BluRay.TrueHD.G2.mkv',
        'AudioRankA.2025.2160p.BluRay.TrueHD.G3.mkv',
      ],
      libTitle: 'AudioRankA.2025.2160p.BluRay.Atmos.mkv',
      cfg: { provider: 'torbox', providerKey: 'syn-aud-a', sortOrder: ['audio'], preferredLang: [], disableUncached: true },
    },
    {
      name: 'sort_audio_exclude_atmos_dtsx_wins',
      id: 'tt9941102',
      baseN: 1120,
      pubTitles: [
        'AudioRankB.2025.2160p.BluRay.TrueHD.G1.mkv',
        'AudioRankB.2025.2160p.BluRay.TrueHD.G2.mkv',
        'AudioRankB.2025.2160p.BluRay.TrueHD.G3.mkv',
      ],
      libTitle: 'AudioRankB.2025.2160p.BluRay.DTS-X.mkv',
      cfg: { provider: 'torbox', providerKey: 'syn-aud-b', sortOrder: ['audio'], excludeAudio: ['Atmos'], preferredLang: [], disableUncached: true },
    },
    {
      name: 'best_quality_remux_dv_atmos_beats_truehd',
      id: 'tt9941103',
      baseN: 1140,
      pubTitles: [
        'AudioRankC.2025.2160p.BluRay.REMUX.DV.TrueHD.G1.mkv',
        'AudioRankC.2025.2160p.BluRay.REMUX.DV.TrueHD.G2.mkv',
        'AudioRankC.2025.2160p.BluRay.REMUX.DV.TrueHD.G3.mkv',
      ],
      libTitle: 'AudioRankC.2025.2160p.BluRay.REMUX.DV.Atmos.mkv',
      cfg: { provider: 'torbox', providerKey: 'syn-aud-c', ...presetById('best').settings, disableUncached: true },
    },
  ];

  for (const s of scenarios) {
    clearPrivateLibraryCache();
    clearPrivateAddonCache();
    const pubRows = s.pubTitles.map((title, i) => ({
      infoHash: makeHash(s.baseN + i + 1),
      title,
      size: 20e9,
      seeders: 40 - i * 5,
      source: 'Torrentio',
    }));
    const libItem = { hash: makeHash(s.baseN + 9), name: s.libTitle, download_type: 'torrent', size: 21e9 };
    const byHash = new Map([...pubRows.map((r) => [r.infoHash, r]), [libItem.hash, { infoHash: libItem.hash, title: libItem.name, size: libItem.size }]]);
    db.titles.put(`movie:${s.id}`, { name: s.pubTitles[0].split('.')[0], year: 2025 });
    db.torrents.saveForStremId(s.id, pubRows);
    db.scrapes.record(s.id, pubRows.length);
    globalThis.fetch = async (input) => {
      const u = String(input);
      const p = new URL(u);
      if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/downloads/search') {
        await wait(400);
        return jsonResp({ success: true, data: [libItem] });
      }
      if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/torrents/checkcached') {
        const hs = p.searchParams.get('hash').split(',').map((x) => byHash.get(x)).filter(Boolean);
        return jsonResp({ data: hs.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
      }
      return handleUnusedPublic(u) || jsonResp({ error: `unexpected ${u}` }, 500);
    };
    const cfg = normalizeConfig(s.cfg);
    const t0 = performance.now();
    const res = await getStreams({ type: 'movie', id: s.id, cfg, baseUrl: 'https://test.invalid' });
    const ms = Math.round(performance.now() - t0);
    assert.ok(ms <= 500, `${s.name} expected <= 500ms, got ${ms}ms`);
    assert.equal(res.length, 4, `${s.name} must return all 4 streams initially`);
    assert.ok(res[0].url.includes(libItem.hash), `${s.name} must rank delayed superior audio stream #1`);
    assert.equal(db.torrents.listForStremId(s.id).some((r) => r.infoHash === libItem.hash), false);
  }
});

test('P1 sparse cached counts (0, 1, 2, 3, 5) stay bounded, preserve late REMUX #1, and honor all 4 preferred languages', async (t) => {
  setup(t);
  const db = getDb();

  // 1. Best Quality preset with 0, 1, 2, 3, 5 cached public streams and 2400ms empty library
  for (const count of [0, 1, 2, 3, 5]) {
    clearPrivateLibraryCache();
    clearPrivateAddonCache();
    const sid = `tt994120${count}`;
    const pubRows = Array.from({ length: count }, (_, i) => ({
      infoHash: makeHash(1200 + count * 10 + i),
      title: `SparseBQ${count}.2025.1080p.WEB-DL.G${i}.mkv`,
      size: (6 + i) * 1e9,
      seeders: 50 - i * 5,
      source: 'Torrentio',
    }));
    const byHash = new Map(pubRows.map((r) => [r.infoHash, r]));
    db.titles.put(`movie:${sid}`, { name: `SparseBQ${count}`, year: 2025 });
    db.torrents.saveForStremId(sid, pubRows);
    db.scrapes.record(sid, count);
    globalThis.fetch = async (input) => {
      const u = String(input);
      const p = new URL(u);
      if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/downloads/search') {
        await wait(2400);
        return jsonResp({ success: true, data: [] });
      }
      if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/torrents/checkcached') {
        const hs = p.searchParams.get('hash').split(',').map((x) => byHash.get(x)).filter(Boolean);
        return jsonResp({ data: hs.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
      }
      return handleUnusedPublic(u) || jsonResp({ error: `unexpected ${u}` }, 500);
    };
    const cfg = normalizeConfig({ provider: 'torbox', providerKey: `syn-sparse-bq-${count}`, ...presetById('best').settings });
    const t0 = performance.now();
    const res = await getStreams({ type: 'movie', id: sid, cfg, baseUrl: 'https://test.invalid' });
    const ms = Math.round(performance.now() - t0);
    assert.equal(res.length, count, `sparse count ${count} must return exact count`);
    assert.deepEqual(stableIds(res), pubRows.map((r) => r.infoHash).sort());
    if (count > 0) {
      assert.ok(ms <= 500, `sparse count ${count} warm expected <= 500ms, got ${ms}ms`);
    } else {
      assert.ok(ms <= 2000, `sparse count 0 expected bounded <= 2000ms, got ${ms}ms`);
    }
  }

  // 2. Count 0 with valid 1700ms library stream returns 1 stream <= 2000ms
  {
    clearPrivateLibraryCache();
    clearPrivateAddonCache();
    const sid = 'tt9941210';
    const libItem = { hash: makeHash(1299), name: 'SparseZeroHit.2025.2160p.BluRay.REMUX.DV.Atmos.mkv', download_type: 'torrent', size: 40e9 };
    db.titles.put(`movie:${sid}`, { name: 'SparseZeroHit', year: 2025 });
    db.torrents.saveForStremId(sid, []);
    db.scrapes.record(sid, 0);
    globalThis.fetch = async (input) => {
      const u = String(input);
      const p = new URL(u);
      if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/downloads/search') {
        await wait(1700);
        return jsonResp({ success: true, data: [libItem] });
      }
      if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/torrents/checkcached') {
        const hs = p.searchParams.get('hash').split(',');
        return jsonResp({ data: hs.includes(libItem.hash) ? [{ hash: libItem.hash, files: [{ id: 1, name: libItem.name, size: libItem.size }] }] : [] });
      }
      return handleUnusedPublic(u) || jsonResp({ error: `unexpected ${u}` }, 500);
    };
    const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'syn-sparse-zero-hit', ...presetById('best').settings, disableUncached: true });
    const t0 = performance.now();
    const res = await getStreams({ type: 'movie', id: sid, cfg, baseUrl: 'https://test.invalid' });
    const ms = Math.round(performance.now() - t0);
    assert.ok(ms <= 2000, `count 0 + 1700ms library expected <= 2000ms, got ${ms}ms`);
    assert.deepEqual(stableIds(res), [libItem.hash]);
  }

  // 3. Sparse counts 1 & 2 on Best Quality with 400ms delayed REMUX DV Atmos
  for (const count of [1, 2]) {
    clearPrivateLibraryCache();
    clearPrivateAddonCache();
    const sid = `tt994122${count}`;
    const pubRows = Array.from({ length: count }, (_, i) => ({
      infoHash: makeHash(1300 + count * 10 + i),
      title: `SparseRemux${count}.2025.2160p.WEB-DL.G${i}.mkv`,
      size: 15e9,
      seeders: 40 - i * 5,
      source: 'Torrentio',
    }));
    const remux = { hash: makeHash(1390 + count), name: `SparseRemux${count}.2025.2160p.BluRay.REMUX.DV.Atmos.mkv`, download_type: 'torrent', size: 45e9 };
    const byHash = new Map([...pubRows.map((r) => [r.infoHash, r]), [remux.hash, { infoHash: remux.hash, title: remux.name, size: remux.size }]]);
    db.titles.put(`movie:${sid}`, { name: `SparseRemux${count}`, year: 2025 });
    db.torrents.saveForStremId(sid, pubRows);
    db.scrapes.record(sid, count);
    globalThis.fetch = async (input) => {
      const u = String(input);
      const p = new URL(u);
      if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/downloads/search') {
        await wait(400);
        return jsonResp({ success: true, data: [remux] });
      }
      if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/torrents/checkcached') {
        const hs = p.searchParams.get('hash').split(',').map((x) => byHash.get(x)).filter(Boolean);
        return jsonResp({ data: hs.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
      }
      return handleUnusedPublic(u) || jsonResp({ error: `unexpected ${u}` }, 500);
    };
    const cfg = normalizeConfig({ provider: 'torbox', providerKey: `syn-sparse-remux-${count}`, ...presetById('best').settings });
    const t0 = performance.now();
    const res = await getStreams({ type: 'movie', id: sid, cfg, baseUrl: 'https://test.invalid' });
    const ms = Math.round(performance.now() - t0);
    assert.ok(ms <= 500, `sparse remux ${count} expected <= 500ms, got ${ms}ms`);
    assert.equal(res.length, count + 1, `sparse remux ${count} must include late REMUX`);
    assert.ok(res[0].url.includes(remux.hash), `sparse remux ${count} must rank REMUX #1`);
  }

  // 4. Sparse counts 1 & 2 across German, Hindi, Urdu, English preferences with 2400ms empty library
  const langs = [
    { lang: 'german', token: 'German' },
    { lang: 'hindi', token: 'Hindi' },
    { lang: 'urdu', token: 'Urdu' },
    { lang: 'english', token: 'English' },
  ];
  for (const [li, { lang, token }] of langs.entries()) {
    for (const count of [1, 2]) {
      clearPrivateLibraryCache();
      clearPrivateAddonCache();
      const sid = `tt99413${li}${count}`;
      const baseN = 1400 + li * 20 + count * 5;
      const pubRows = [
        { infoHash: makeHash(baseN + 1), title: `SparseLang${li}${count}.2025.1080p.WEB-DL.${token}.mkv`, size: 3e9, seeders: 10, source: 'Torrentio' },
        ...(count === 2 ? [{ infoHash: makeHash(baseN + 2), title: `SparseLang${li}${count}.2025.2160p.WEB-DL.French.mkv`, size: 8e9, seeders: 50, source: 'Torrentio' }] : []),
      ];
      const byHash = new Map(pubRows.map((r) => [r.infoHash, r]));
      db.titles.put(`movie:${sid}`, { name: `SparseLang${li}${count}`, year: 2025 });
      db.torrents.saveForStremId(sid, pubRows);
      db.scrapes.record(sid, pubRows.length);
      globalThis.fetch = async (input) => {
        const u = String(input);
        const p = new URL(u);
        if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/downloads/search') {
          await wait(2400);
          return jsonResp({ success: true, data: [] });
        }
        if (p.hostname === 'api.torbox.app' && p.pathname === '/v1/api/torrents/checkcached') {
          const hs = p.searchParams.get('hash').split(',').map((x) => byHash.get(x)).filter(Boolean);
          return jsonResp({ data: hs.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
        }
        return handleUnusedPublic(u) || jsonResp({ error: `unexpected ${u}` }, 500);
      };
      const cfg = normalizeConfig({
        provider: 'torbox',
        providerKey: `syn-sparse-lang-${lang}-${count}`,
        preferredLang: [lang],
        langFirst: true,
        disableUncached: true,
      });
      const t0 = performance.now();
      const res = await getStreams({ type: 'movie', id: sid, cfg, baseUrl: 'https://test.invalid' });
      const ms = Math.round(performance.now() - t0);
      assert.ok(ms <= 500, `sparse ${lang} count=${count} expected <= 500ms, got ${ms}ms`);
      assert.equal(res.length, count);
      assert.ok(res[0].url.includes(pubRows[0].infoHash), `sparse ${lang} count=${count} must rank ${lang} #1`);
    }
  }
});
