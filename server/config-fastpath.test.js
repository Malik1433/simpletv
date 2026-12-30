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
