import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import { mockFetch, quiet, hash } from './test/fetch-mock.js';
import { normalizeConfig } from './config.js';
import { getStreams } from './addon.js';
import { getDb, openDb } from './db.js';
import { adminSaveIndexers } from './billing.js';
import { findTorrents, clearPrivateUsenetCache } from './sources/index.js';
import { clearNewznabCache } from './sources/newznab.js';
import torboxSearch, {
  torboxSearchMode,
  torboxSearchHealth,
  resetTorboxSearchState,
  sanitizeLibraryQuery,
} from './sources/torbox-search.js';
import { createHostGuard, resetHostGuards, settle } from './sources/util.js';
import { enrich } from './pipeline/enrich.js';
import { formatStream } from './pipeline/format.js';
import { renderTemplate, templateValues } from './pipeline/template.js';
import { readTracks } from './tracks.js';
import { inspectTracks, knownTracks } from './track-probe.js';
import { inc, resetMetrics } from './metrics.js';
import { createStoredConfig } from './config-store.js';
import { _setLookup } from './ssrf.js';
import { app } from './index.js';

const NATIVE_FETCH = globalThis.fetch;
const md5 = (s) => crypto.createHash('md5').update(String(s)).digest('hex');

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

function ebmlElem(idHex, ...parts) {
  const payload = Buffer.concat(parts);
  assert.ok(payload.length < 127, 'EBML test element too large');
  return Buffer.concat([Buffer.from(idHex, 'hex'), Buffer.from([0x80 + payload.length]), payload]);
}

function buildSyntheticMkv() {
  const track = (type, lang) => ebmlElem('ae', ebmlElem('83', Buffer.from([type])), ebmlElem('22b59c', Buffer.from(lang)));
  const header = ebmlElem('1a45dfa3', ebmlElem('4282', Buffer.from('matroska')));
  const tracks = ebmlElem('1654ae6b', track(1, 'eng'), track(2, 'ger'), track(2, 'eng'), track(17, 'fre'));
  const cluster = Buffer.alloc(64 * 1024, 0xab);
  return Buffer.concat([header, Buffer.from('18538067ff', 'hex'), tracks, cluster]);
}

function mp4Box(type, ...parts) {
  const buf = Buffer.concat([Buffer.alloc(4), Buffer.from(type), ...parts]);
  buf.writeUInt32BE(buf.length, 0);
  return buf;
}

function buildSyntheticMp4() {
  // ISO 639-2 code 'deu' packed in 5-bit slots: d=4, e=5, u=21
  const langBits = (4 << 10) + (5 << 5) + 21;
  const mdhd = Buffer.alloc(24);
  mdhd[0] = 0; // version 0
  mdhd.writeUInt16BE(langBits, 20);
  const trak = mp4Box('trak', mp4Box('mdia', mp4Box('mdhd', mdhd), mp4Box('hdlr', Buffer.alloc(8), Buffer.from('soun'))));
  const ftyp = mp4Box('ftyp', Buffer.from('isom'), Buffer.alloc(4), Buffer.from('isom'));
  const moov = mp4Box('moov', trak);
  const mdat = mp4Box('mdat', Buffer.alloc(32 * 1024, 0xcd));
  return Buffer.concat([ftyp, moov, mdat]);
}

test('Newznab fast-path ON keeps warm/cold within SLA and preserves delayed German Newznab when DB lacks German', async (t) => {
  quiet(t);
  clearNewznabCache();
  resetTorboxSearchState();
  resetHostGuards();
  const db = getDb();
  adminSaveIndexers({ newznab: [{ name: 'FastPathTest', url: 'https://fp-nzb.invalid/api', apiKey: 'test-key' }] });
  t.after(() => {
    clearNewznabCache();
    adminSaveIndexers({ newznab: [], torznab: [] });
  });

  const coldId = 'tt9910001';
  const warmPrefId = 'tt9910002';
  const coldRows = [1, 2, 3].map((i) => ({ infoHash: hash(String(i)), title: `FastMovie.2025.2160p.German.WEB-DL.G${i}.mkv`, size: 1e9, seeders: 10 }));
  const enRows = [4, 5, 6].map((i) => ({ infoHash: hash(String(i)), title: `EnOnly.2025.1080p.English.WEB-DL.G${i}.mkv`, size: 1e9, seeders: 10 }));
  const nzbColdUrl = 'https://fp-nzb.invalid/dl/cold.nzb?apikey=k';
  const nzbEnUrl = 'https://fp-nzb.invalid/dl/en-only-de.nzb?apikey=k';
  const nzbColdTitle = 'FastMovie.2025.2160p.German.NZB.mkv';
  const nzbDeTitle = 'EnOnly.2025.2160p.German.NZB.mkv';
  const nzbs = new Map([
    [md5(nzbColdUrl), nzbColdTitle],
    [md5(nzbEnUrl), nzbDeTitle],
  ]);

  db.torrents.saveForStremId(warmPrefId, enRows);
  db.scrapes.record(warmPrefId, enRows.length);

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const u = String(input);
    if (/cinemeta/.test(u)) return new Response(JSON.stringify({ meta: { name: 'FastMovie', year: 2025 } }), { headers: { 'content-type': 'application/json' } });
    if (/torrentio/.test(u)) { await wait(120); return new Response(JSON.stringify({ streams: coldRows }), { headers: { 'content-type': 'application/json' } }); }
    if (/zilean/.test(u)) { await wait(2900); return new Response('[]', { headers: { 'content-type': 'application/json' } }); }
    if (/search-api/.test(u)) { await wait(100); return new Response(JSON.stringify({ success: true, data: { torrents: [] } }), { headers: { 'content-type': 'application/json' } }); }
    if (/fp-nzb\.invalid\/api/.test(u)) {
      const isWarmEn = u.includes('9910002');
      await wait(isWarmEn ? 650 : 20);
      const url = isWarmEn ? nzbEnUrl : nzbColdUrl;
      const title = isWarmEn ? nzbDeTitle : nzbColdTitle;
      return new Response(nzbXml([{ url, title, size: 2e9 }]), { headers: { 'content-type': 'application/xml' } });
    }
    if (/usenet\/checkcached/.test(u)) {
      return new Response(JSON.stringify({
        success: true,
        data: [...nzbs.entries()].map(([h, name]) => ({ hash: h, files: [{ id: 1, name, size: 2e9 }] })),
      }), { headers: { 'content-type': 'application/json' } });
    }
    if (/torrents\/checkcached/.test(u)) {
      const all = [...coldRows, ...enRows];
      const hit = all.filter((r) => u.includes(r.infoHash));
      await wait(50);
      return new Response(JSON.stringify({ data: hit.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) }), { headers: { 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 404 });
  };
  t.after(() => { globalThis.fetch = origFetch; });

  const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'p0-fp-key', disableUncached: true, preferredLang: ['german'] });
  const t0 = performance.now();
  const cold = await getStreams({ type: 'movie', id: coldId, cfg, baseUrl: 'https://test.invalid' });
  const coldMs = performance.now() - t0;
  assert.ok(coldMs <= 2000, `coldMs ${coldMs} exceeded 2000ms`);
  assert.ok(cold.some((s) => s.behaviorHints?.filename === nzbColdTitle));

  await wait(1600);
  const t1 = performance.now();
  const warm = await getStreams({ type: 'movie', id: coldId, cfg, baseUrl: 'https://test.invalid' });
  const warmMs = performance.now() - t1;
  assert.ok(warmMs <= 500, `warmMs ${warmMs} exceeded 500ms`);
  assert.equal(warm.length, 4);

  // Delayed German Newznab must NOT be dropped when DB snapshot only contains English streams.
  const enOnlyRes = await getStreams({ type: 'movie', id: warmPrefId, cfg, baseUrl: 'https://test.invalid' });
  assert.ok(enOnlyRes.some((s) => s.behaviorHints?.filename === nzbDeTitle), 'delayed preferred German NZB must be awaited');
});

test('Newznab-only valid results return all NZBs within cold budget and never save partial DB snapshots', async (t) => {
  quiet(t);
  clearNewznabCache();
  resetTorboxSearchState();
  adminSaveIndexers({ newznab: [{ name: 'OnlyTest', url: 'https://only-p0.invalid/api', apiKey: 'k' }] });
  t.after(() => {
    clearNewznabCache();
    adminSaveIndexers({ newznab: [], torznab: [] });
  });

  const id = 'tt9910010';
  const n1 = { url: 'https://only-p0.invalid/dl/1.nzb', title: 'Unique.2025.2160p.German.NZB.mkv', size: 3e9 };
  const n2 = { url: 'https://only-p0.invalid/dl/2.nzb', title: 'Unique.2025.1080p.English.NZB.mkv', size: 1.5e9 };
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const u = String(input);
    if (/cinemeta/.test(u)) return new Response(JSON.stringify({ meta: { name: 'Unique', year: 2025 } }), { headers: { 'content-type': 'application/json' } });
    if (/zilean/.test(u)) { await wait(2900); return new Response('[]', { headers: { 'content-type': 'application/json' } }); }
    if (/only-p0\.invalid\/api/.test(u)) { await wait(60); return new Response(nzbXml([n1, n2]), { headers: { 'content-type': 'application/xml' } }); }
    if (/usenet\/checkcached/.test(u)) {
      return new Response(JSON.stringify({
        success: true,
        data: [n1, n2].map((n) => ({ hash: md5(n.url), files: [{ id: 1, name: n.title, size: n.size }] })),
      }), { headers: { 'content-type': 'application/json' } });
    }
    if (/search-api/.test(u)) return new Response(JSON.stringify({ success: true, data: { torrents: [] } }), { headers: { 'content-type': 'application/json' } });
    return new Response('{}', { status: 404 });
  };
  t.after(() => { globalThis.fetch = NATIVE_FETCH; });

  const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'p0-only-nzb', disableUncached: true, preferredLang: ['german'] });
  const t0 = performance.now();
  const list = await getStreams({ type: 'movie', id, cfg, baseUrl: 'https://test.invalid' });
  const ms = performance.now() - t0;
  assert.ok(ms <= 2000, `cold ${ms}ms > 2000ms`);
  assert.equal(list.length, 2);

  // Confirm partial return on stale/cold never overwrites complete DB snapshot.
  const db = openDb(':memory:');
  t.after(() => db.close());
  const mock = mockFetch([[/cinemeta/, () => ({ meta: { name: 'PartialGuard', year: 2025 } })]]);
  t.after(() => { mock.restore(); globalThis.fetch = NATIVE_FETCH; });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const partialSources = [{
    id: 'split',
    tasks: () => [
      { label: 'fast', run: async () => [1, 2, 3].map((i) => ({ infoHash: hash(String(i)), title: `PartialGuard.2025.2160p.G${i}.mkv`, size: 1e9, seeders: 5 })) },
      { label: 'slow', run: async () => { await gate; return [{ infoHash: hash('9'), title: 'PartialGuard.2025.2160p.G9.mkv', size: 2e9, seeders: 9 }]; } },
    ],
  }];
  const early = await findTorrents('movie', 'tt9910011', { db, sources: partialSources, user: { provider: 'torbox' }, previewMs: 40 });
  assert.equal(db.torrents.listForStremId('tt9910011').length, 0, 'partial preview must not persist incomplete DB snapshot');
  release();
  await early.complete;
  assert.equal(db.torrents.listForStremId('tt9910011').length, 4, 'complete background job must persist all 4 items');
});

test('TorBox defaults to official library API (0 search-api calls), and opt-in global mode backs off exponentially (15m->30m->60m)', async (t) => {
  delete process.env.TORBOX_SEARCH_MODE;
  delete process.env.TORBOX_SEARCH_API_BASE;
  resetTorboxSearchState();
  t.after(() => {
    delete process.env.TORBOX_SEARCH_MODE;
    delete process.env.TORBOX_SEARCH_API_BASE;
    resetTorboxSearchState();
  });

  assert.equal(sanitizeLibraryQuery('Dexter: Resurrection'), 'Dexter Resurrection');
  assert.equal(sanitizeLibraryQuery('A | B — C A D E F G H I J K'), 'A B C D E F G H I J');
  assert.equal(torboxSearchMode(), 'library');

  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  let shouldFailDns = true;
  const mock = mockFetch([
    [/search-api/, () => {
      if (shouldFailDns) throw new Error('fetch failed', { cause: { code: 'ENOTFOUND' } });
      return { success: true, data: { torrents: [] } };
    }],
    [/downloads\/search/, () => ({ success: true, data: [] })],
  ]);
  t.after(() => mock.restore());

  const run = (key) => torboxSearch.tasks({
    type: 'movie', name: 'Dexter: Resurrection', imdbId: 'tt9910020', user: { provider: 'torbox', key },
  })[0].run();

  // Default mode: official personal-library endpoint ONLY, zero automatic calls to search-api.
  await run('default-lib-key');
  assert.equal(mock.urls(/search-api/).length, 0);
  assert.equal(mock.urls(/downloads\/search/).length, 1);
  assert.equal(new URL(mock.urls(/downloads\/search/)[0]).searchParams.get('query'), 'Dexter Resurrection');

  // Explicit global opt-in: exponential DNS backoff + recovery reset.
  process.env.TORBOX_SEARCH_MODE = 'global';
  assert.equal(torboxSearchMode(), 'global');

  await run('dns-key-1');
  assert.equal(torboxSearchHealth().dnsStrikes, 1);
  assert.equal(torboxSearchHealth().retryInSec, 15 * 60);

  now += 15 * 60_000 + 1;
  await run('dns-key-2');
  assert.equal(torboxSearchHealth().dnsStrikes, 2);
  assert.equal(torboxSearchHealth().retryInSec, 30 * 60);

  now += 30 * 60_000 + 1;
  await run('dns-key-3');
  assert.equal(torboxSearchHealth().dnsStrikes, 3);
  assert.equal(torboxSearchHealth().retryInSec, 60 * 60);

  // Recovery resets strikes immediately.
  shouldFailDns = false;
  now += 60 * 60_000 + 1;
  await run('dns-key-4');
  assert.equal(torboxSearchHealth().dnsStrikes, 0);
  assert.equal(torboxSearchMode(), 'global');
});

test('HostGuard backs off on 500/502/504/ECONNRESET, Knaben backs off on 405, and /health flags >15% as degraded', async (t) => {
  quiet(t);
  resetHostGuards();
  resetMetrics();
  let now = 5_000_000;
  t.mock.method(Date, 'now', () => now);
  const g = createHostGuard('p1-test-guard', { maxConcurrent: 1, minGapMs: 0, baseCooldownMs: 10_000, maxCooldownMs: 40_000, now: () => now });
  for (const status of [500, 502, 504]) {
    await assert.rejects(g.run(async () => { throw Object.assign(new Error('err'), { status }); }));
    assert.ok(g.state().cooldownSec > 0, `HTTP ${status} should activate cooldown`);
    now += 60_000;
  }
  await assert.rejects(g.run(async () => { throw Object.assign(new Error('reset'), { cause: { code: 'ECONNRESET' } }); }));
  assert.ok(g.state().cooldownSec > 0, 'ECONNRESET should activate cooldown');

  const knaben = (await import('./sources/knaben.js')).default;
  const mock = mockFetch([[/api\.knaben\.org\/v1/, () => ({ __reply: true, status: 405, body: {} })]]);
  t.after(() => { mock.restore(); globalThis.fetch = NATIVE_FETCH; });
  const task = knaben.tasks({ type: 'movie', name: 'UniqueKnaben', movieQueries: ['UniqueKnaben 2025'] })[0];
  await settle('knaben', task.run, 'knaben');
  const callsAfterFirst = mock.calls.length;
  await settle('knaben', task.run, 'knaben');
  assert.equal(mock.calls.length, callsAfterFirst, 'Knaben 405 should trigger cooldown');

  // /health marks 20% fail rate as degraded (>15%).
  inc('source.p1-degraded-probe.ok', 8);
  inc('source.p1-degraded-probe.fail', 2);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  const h = await NATIVE_FETCH(`http://127.0.0.1:${server.address().port}/health`).then((r) => r.json());
  assert.equal(h.sources['p1-degraded-probe'].status, 'degraded');
});

test('enrich/format/template enforce all 5 distinct audio states and never verify unknown/inferred/subtitle-only tracks', () => {
  const rows = enrich([
    { infoHash: hash('1'), title: 'Film.2025.German.Hindi.1080p.mkv', size: 1e9 },
    { infoHash: hash('2'), title: 'Film.2025.German.Hindi.English.MULTI.1080p.mkv', size: 1e9 },
    { infoHash: hash('3'), title: 'Film.2025.German.Hindi.1080p.mkv', size: 1e9 },
    { infoHash: hash('4'), title: 'Film.2025.Hindi.German.1080p.mkv', size: 1e9 },
    { infoHash: hash('5'), title: 'Film.2025.English.Subs.German.Subs.1080p.mkv', size: 1e9 },
    { infoHash: hash('6'), title: 'Film.2025.1080p.WEB-DL.mkv', size: 1e9 },
  ], {
    filesMap: new Map([
      [hash('1'), [{ id: 0, name: 'Film.2025.German.Hindi.1080p.mkv', tracks: { audio: ['english'], subtitles: ['german'], count: 1, unknown: 0 } }]],
      [hash('2'), [{ id: 0, name: 'Film.2025.German.Hindi.English.MULTI.1080p.mkv', tracks: { audio: ['german'], subtitles: ['hindi'], count: 2, unknown: 1 } }]],
      [hash('3'), [{ id: 0, name: 'Film.2025.German.Hindi.1080p.mkv', tracks: { audio: [], subtitles: [], count: 1, unknown: 1 } }]],
    ]),
  });

  const [verified, partial, unknown, inferred, subsOnly, none] = rows;
  assert.equal(verified.audioState, 'verified_container');
  assert.equal(verified.audioVerified, true);
  assert.deepEqual(verified.languages, ['english']);
  assert.deepEqual(verified.subtitles, ['german']);

  assert.equal(partial.audioState, 'partial_container');
  assert.equal(partial.audioVerified, false);
  assert.deepEqual(partial.languages, ['german']);

  assert.equal(unknown.audioState, 'unknown_container');
  assert.equal(unknown.audioVerified, false);
  assert.deepEqual(unknown.languages, []);

  assert.equal(inferred.audioState, 'filename_inferred');
  assert.equal(inferred.audioVerified, false);

  assert.equal(subsOnly.audioState, 'subtitle_only');
  assert.equal(subsOnly.audioVerified, false);
  assert.deepEqual(subsOnly.languages, []);
  assert.ok(subsOnly.subtitles.includes('german'));

  assert.equal(none.audioState, 'none');
  assert.equal(none.audioVerified, false);

  const ctxV = { baseUrl: 'https://x', encodedConfig: 'c', providerShort: 'TB', verifyTracks: true };
  const sVerified = formatStream(verified, ctxV);
  const sPartial = formatStream(partial, ctxV);
  const sUnknown = formatStream(unknown, ctxV);
  const sInferred = formatStream(inferred, ctxV);
  const sSubsOnly = formatStream(subsOnly, ctxV);
  const sDefault = formatStream(inferred, { ...ctxV, verifyTracks: false });

  assert.match(sVerified.title, /✓ Verified container audio · Audio tags: english · Subtitles: german/);
  assert.match(sPartial.title, /Partial container audio · Audio tags: german, 1 unknown · Subtitles: hindi/);
  assert.doesNotMatch(sPartial.title, /✓ Verified/);
  assert.match(sUnknown.title, /Unknown audio language · Audio tags: 1 unknown/);
  assert.doesNotMatch(sUnknown.title, /✓ Verified/);
  assert.doesNotMatch(sUnknown.title.split('\n').at(-1), /german|hindi/i);
  assert.match(sInferred.title, /Filename-inferred \(unverified\)/);
  assert.doesNotMatch(sInferred.title, /✓ Verified/);
  assert.match(sSubsOnly.title, /Subtitle-only \(audio unverified\)/);
  assert.doesNotMatch(sSubsOnly.title, /✓ Verified|🗣️/);
  assert.doesNotMatch(sDefault.title, /✓ Verified/);

  assert.equal(renderTemplate('{audioState}|{audioVerified}|{audioSource}', templateValues(verified, ctxV)), 'Verified container|Verified|container');
  assert.equal(renderTemplate('{audioState}|[{audioVerified}]{audioSource}', templateValues(partial, ctxV)), 'Partial container|container');
  assert.equal(renderTemplate('{audioState}|[{audioVerified}]{audioSource}', templateValues(unknown, ctxV)), 'Unknown audio|container');
  assert.equal(renderTemplate('{audioState}|[{audioVerified}]{audioSource}', templateValues(inferred, ctxV)), 'Filename inferred|filename');
  assert.equal(renderTemplate('{audioState}|[{audioVerified}]{audioSource}', templateValues(subsOnly, ctxV)), 'Subtitle only|subtitle_only');
});

test('multi-account isolation covers userNewznab, TorBox library, and verified track cache with zero leakage', async (t) => {
  quiet(t);
  clearNewznabCache();
  resetTorboxSearchState();
  _setLookup(async () => [{ address: '93.184.216.34' }]);
  t.after(() => {
    clearNewznabCache();
    _setLookup();
  });

  const mkv = buildSyntheticMkv();
  await inspectTracks('acct-a', hash('a'), 0, 'https://cdn.tb-cdn.io/a.mkv', async () => mkv);
  assert.deepEqual(knownTracks('acct-a', hash('a'), 0)?.audio, ['german', 'english']);
  assert.equal(knownTracks('acct-b', hash('a'), 0), undefined);

  const id = 'tt9910099';
  const nzbA = { url: 'https://iso-a.invalid/dl/1.nzb?apikey=a', title: 'Iso.2025.2160p.German.NzbA.mkv', size: 2e9 };
  const nzbB = { url: 'https://iso-b.invalid/dl/1.nzb?apikey=b', title: 'Iso.2025.2160p.German.NzbB.mkv', size: 2e9 };
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const u = String(input);
    const isA = String(init.headers?.authorization || '').includes('iso-tb-a');
    if (/cinemeta/.test(u)) return new Response(JSON.stringify({ meta: { name: 'Iso', year: 2025 } }), { headers: { 'content-type': 'application/json' } });
    if (/search-api/.test(u)) return new Response(JSON.stringify({ success: true, data: { torrents: [] } }), { headers: { 'content-type': 'application/json' } });
    if (/torrentio/.test(u)) return new Response('{"streams":[]}', { headers: { 'content-type': 'application/json' } });
    if (/iso-a\.invalid\/api/.test(u)) return new Response(nzbXml([nzbA]), { headers: { 'content-type': 'application/xml' } });
    if (/iso-b\.invalid\/api/.test(u)) return new Response(nzbXml([nzbB]), { headers: { 'content-type': 'application/xml' } });
    if (/usenet\/checkcached/.test(u)) {
      const target = isA ? nzbA : nzbB;
      return new Response(JSON.stringify({ success: true, data: [{ hash: md5(target.url), files: [{ id: 1, name: target.title, size: target.size }] }] }), { headers: { 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 404 });
  };
  t.after(() => { globalThis.fetch = origFetch; });

  const cfgA = normalizeConfig({ provider: 'torbox', providerKey: 'iso-tb-a', disableUncached: true, userNewznab: [{ name: 'A', url: 'https://iso-a.invalid/api', apiKey: 'a' }] });
  const cfgB = normalizeConfig({ provider: 'torbox', providerKey: 'iso-tb-b', disableUncached: true, userNewznab: [{ name: 'B', url: 'https://iso-b.invalid/api', apiKey: 'b' }] });
  const [outA, outB] = await Promise.all([
    getStreams({ type: 'movie', id, cfg: cfgA, baseUrl: 'https://test.invalid' }),
    getStreams({ type: 'movie', id, cfg: cfgB, baseUrl: 'https://test.invalid' }),
  ]);
  assert.deepEqual(outA.map((s) => s.behaviorHints?.filename), [nzbA.title]);
  assert.deepEqual(outB.map((s) => s.behaviorHints?.filename), [nzbB.title]);
});

test('authorized synthetic MKV & MP4 media verify /playback 302 startup, byte-range buffering, and real container audio tracks', async (t) => {
  quiet(t);
  const files = {
    mkv: buildSyntheticMkv(),
    mp4: buildSyntheticMp4(),
  };
  const mediaServer = http.createServer((req, res) => {
    const key = req.url?.includes('sample.mp4') ? 'mp4' : 'mkv';
    const buf = files[key];
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d+)-(\d*)$/.exec(range);
      const start = Number(m[1]);
      const end = m[2] ? Math.min(Number(m[2]), buf.length - 1) : buf.length - 1;
      res.writeHead(206, {
        'content-type': key === 'mp4' ? 'video/mp4' : 'video/x-matroska',
        'accept-ranges': 'bytes',
        'content-range': `bytes ${start}-${end}/${buf.length}`,
        'content-length': end - start + 1,
      });
      res.end(buf.subarray(start, end + 1));
      return;
    }
    res.writeHead(200, { 'accept-ranges': 'bytes', 'content-length': buf.length });
    res.end(buf);
  });
  await new Promise((resolve) => mediaServer.listen(0, '127.0.0.1', resolve));
  const mediaBase = `http://127.0.0.1:${mediaServer.address().port}`;
  const addonServer = app.listen(0);
  await new Promise((resolve) => addonServer.once('listening', resolve));
  const addonBase = `http://127.0.0.1:${addonServer.address().port}`;

  const mkvHash = hash('d');
  const mp4Hash = hash('e');
  globalThis.fetch = async (input, init) => {
    const u = String(input);
    if (u.startsWith('http://127.0.0.1:')) return NATIVE_FETCH(input, init);
    if (/cinemeta/.test(u)) return new Response(JSON.stringify({ meta: { name: 'AuthSample', year: 2025 } }), { headers: { 'content-type': 'application/json' } });
    if (/torrents\/checkcached/.test(u)) {
      const list = [];
      if (u.includes(mkvHash)) list.push({ hash: mkvHash, files: [{ id: 1, name: 'AuthSample.2025.French.Only.1080p.mkv', size: files.mkv.length }] });
      if (u.includes(mp4Hash)) list.push({ hash: mp4Hash, files: [{ id: 2, name: 'AuthSample.2025.French.Only.1080p.mp4', size: files.mp4.length }] });
      return new Response(JSON.stringify({ data: list }), { headers: { 'content-type': 'application/json' } });
    }
    if (/torrents\/mylist/.test(u)) {
      return new Response(JSON.stringify({
        success: true,
        data: [
          { id: 10, hash: mkvHash, download_finished: true, download_present: true, files: [{ id: 1, name: 'AuthSample.2025.French.Only.1080p.mkv', short_name: 'AuthSample.2025.French.Only.1080p.mkv', size: files.mkv.length }] },
          { id: 11, hash: mp4Hash, download_finished: true, download_present: true, files: [{ id: 2, name: 'AuthSample.2025.French.Only.1080p.mp4', short_name: 'AuthSample.2025.French.Only.1080p.mp4', size: files.mp4.length }] },
        ],
      }), { headers: { 'content-type': 'application/json' } });
    }
    if (/torrents\/requestdl/.test(u)) {
      const target = u.includes('torrent_id=11') ? `${mediaBase}/sample.mp4` : `${mediaBase}/sample.mkv`;
      return new Response(JSON.stringify({ success: true, data: target }), { headers: { 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 404 });
  };
  t.after(() => {
    globalThis.fetch = NATIVE_FETCH;
    addonServer.close();
    mediaServer.close();
  });

  const { token } = createStoredConfig({ provider: 'torbox', providerKey: 'auth-media-tb-key', disableUncached: true, verifyTracks: true });
  for (const [kind, h, expectedAudio, expectedSubs] of [
    ['mkv', mkvHash, ['german', 'english'], ['french']],
    ['mp4', mp4Hash, ['german'], []],
  ]) {
    const t0 = performance.now();
    const redirectRes = await NATIVE_FETCH(`${addonBase}/playback/${token}/${h}?id=tt9910555`, { redirect: 'manual' });
    const startupMs = Math.round(performance.now() - t0);
    assert.equal(redirectRes.status, 302, `${kind} /playback should 302 (got ${redirectRes.status}: ${redirectRes.status === 302 ? '' : await redirectRes.text()})`);
    assert.ok(startupMs < 500, `${kind} startup ${startupMs}ms too slow`);
    const targetUrl = redirectRes.headers.get('location');
    assert.equal(targetUrl, `${mediaBase}/sample.${kind}`);

    // Simulate sequential player range buffering across the entire authorized media file.
    const chunkSize = 16 * 1024;
    const chunks = [];
    let offset = 0;
    while (offset < files[kind].length) {
      const end = Math.min(offset + chunkSize - 1, files[kind].length - 1);
      const r = await NATIVE_FETCH(targetUrl, { headers: { Range: `bytes=${offset}-${end}` } });
      assert.equal(r.status, 206);
      chunks.push(Buffer.from(await r.arrayBuffer()));
      offset = end + 1;
    }
    const streamed = Buffer.concat(chunks);
    assert.ok(streamed.equals(files[kind]), `${kind} buffered bytes must match source exactly`);

    // Verify real binary container audio tracks override misleading "French.Only" filename.
    const parsedTracks = readTracks(streamed.subarray(0, 262144));
    assert.deepEqual(parsedTracks?.audio, expectedAudio);
    assert.deepEqual(parsedTracks?.subtitles, expectedSubs);
    const [enriched] = enrich([{ infoHash: h, title: `AuthSample.2025.French.Only.1080p.${kind}` }], {
      filesMap: new Map([[h, [{ id: 1, name: `AuthSample.2025.French.Only.1080p.${kind}`, tracks: parsedTracks }]]]),
    });
    assert.equal(enriched.audioVerified, true);
    assert.deepEqual(enriched.languages, expectedAudio);
    const streamObj = formatStream(enriched, { baseUrl: addonBase, encodedConfig: token, providerShort: 'TB', verifyTracks: true });
    assert.match(streamObj.title, /✓ Verified container audio · Audio tags:/);
    assert.ok(streamObj.title.includes(expectedAudio.join(', ')));
  }
});

test('Newznab-only repeat requests stay <= 500ms, expire cleanly, refresh in background, and isolate accounts from SQLite', async (t) => {
  quiet(t);
  clearNewznabCache();
  clearPrivateUsenetCache();
  resetTorboxSearchState();
  adminSaveIndexers({ newznab: [{ name: 'NzbOnlyFast', url: 'https://nzb-only-fast.invalid/api', apiKey: 'k' }] });
  t.after(() => {
    clearNewznabCache();
    clearPrivateUsenetCache();
    adminSaveIndexers({ newznab: [], torznab: [] });
  });

  const db = getDb();
  const id = 'tt9910200';
  const n1 = { url: 'https://nzb-only-fast.invalid/dl/de.nzb', title: 'OnlyFast.2025.2160p.German.NZB.mkv', size: 3e9 };
  const n2 = { url: 'https://nzb-only-fast.invalid/dl/en.nzb', title: 'OnlyFast.2025.1080p.English.NZB.mkv', size: 1.5e9 };
  let publicCalls = 0;
  let pubLater = false;
  const latePub = { infoHash: hash('f'), title: 'OnlyFast.2025.2160p.German.LatePub.mkv', size: 2e9 };

  globalThis.fetch = async (input, init = {}) => {
    const u = String(input);
    if (/cinemeta/.test(u)) return new Response(JSON.stringify({ meta: { name: 'OnlyFast', year: 2025 } }), { headers: { 'content-type': 'application/json' } });
    if (/zilean/.test(u)) {
      publicCalls++;
      await wait(1200);
      return new Response(JSON.stringify(pubLater ? [{ info_hash: latePub.infoHash, raw_title: latePub.title, size: latePub.size }] : []), { headers: { 'content-type': 'application/json' } });
    }
    if (/nzb-only-fast\.invalid\/api/.test(u)) {
      await wait(40);
      return new Response(nzbXml([n1, n2]), { headers: { 'content-type': 'application/xml' } });
    }
    if (/downloads\/search/.test(u)) return new Response(JSON.stringify({ success: true, data: [] }), { headers: { 'content-type': 'application/json' } });
    if (/usenet\/checkcached/.test(u)) {
      const body = init.body ? JSON.parse(init.body) : { hashes: [] };
      const all = [n1, n2].map((n) => ({ hash: md5(n.url), files: [{ id: 1, name: n.title, size: n.size }] }));
      return new Response(JSON.stringify({
        success: true,
        data: all.filter((item) => body.hashes.includes(item.hash)),
      }), { headers: { 'content-type': 'application/json' } });
    }
    if (/torrents\/checkcached/.test(u)) {
      return new Response(JSON.stringify({
        data: u.includes(latePub.infoHash) ? [{ hash: latePub.infoHash, files: [{ id: 1, name: latePub.title, size: latePub.size }] }] : [],
      }), { headers: { 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 404 });
  };
  t.after(() => { globalThis.fetch = NATIVE_FETCH; });

  const cfgA = normalizeConfig({ provider: 'torbox', providerKey: 'nzb-repeat-a', disableUncached: true, preferredLang: ['german'] });
  const cfgB = normalizeConfig({ provider: 'torbox', providerKey: 'nzb-repeat-b', disableUncached: true, preferredLang: ['german'] });

  // 1. Cold request discovers both NZBs within 2000ms and never stores private NZBs in public SQLite.
  const t0 = performance.now();
  const cold = await getStreams({ type: 'movie', id, cfg: cfgA, baseUrl: 'https://test.invalid' });
  assert.ok(performance.now() - t0 <= 2000);
  assert.deepEqual(cold.map((s) => s.behaviorHints?.filename).sort(), [n1.title, n2.title].sort());
  assert.equal(db.torrents.listForStremId(id).length, 0);

  // 2. Wait until background public scrape finishes with found=0, then repeat MUST stay <= 500ms.
  await wait(1400);
  assert.equal(db.scrapes.get(id)?.found, 0);
  const callsBeforeWarm = publicCalls;
  const t1 = performance.now();
  const warm = await getStreams({ type: 'movie', id, cfg: cfgA, baseUrl: 'https://test.invalid' });
  const warmMs = performance.now() - t1;
  assert.ok(warmMs <= 500, `Newznab-only repeat warmMs ${warmMs} > 500ms`);
  assert.deepEqual(warm.map((s) => s.behaviorHints?.filename).sort(), [n1.title, n2.title].sort());
  assert.equal(publicCalls, callsBeforeWarm, 'fresh public-empty window must avoid re-scraping all public sources');

  // 3. Another account must NOT inherit cfgA's privateUsenetCache.
  const tB0 = performance.now();
  const outB = await getStreams({ type: 'movie', id, cfg: cfgB, baseUrl: 'https://test.invalid' });
  assert.equal(outB.length, 2);
  assert.equal(db.torrents.listForStremId(id).length, 0);
  assert.ok(performance.now() - tB0 <= 2000);

  // 4. Expire public-empty snapshot past 5 minutes -> repeat stays <= 500ms while background refresh finds & saves latePub!
  const idExp = 'tt9910201';
  let pubCalls = 0;
  let pubReturnsLate = false;
  const pubSrc = {
    id: 'pub-exp-test',
    tasks: () => [{
      label: 'pub-exp',
      run: async () => {
        pubCalls++;
        if (pubReturnsLate) await wait(600);
        return pubReturnsLate ? [{ infoHash: latePub.infoHash, title: latePub.title, size: latePub.size, seeders: 10, source: 'PubTest' }] : [];
      },
    }],
  };
  const { default: newznabSrc } = await import('./sources/newznab.js');
  const userExp = { provider: 'torbox', key: 'nzb-repeat-a', usenetEnabled: true };
  // Prime privateUsenetCache and public found=0.
  const firstExp = await findTorrents('movie', idExp, { db, sources: [pubSrc, newznabSrc], user: userExp, previewMs: 1100 });
  assert.equal(firstExp.usenet?.length, 2);
  assert.equal(db.torrents.listForStremId(idExp).length, 0);
  // Expire public-empty window (6 min > 5 min), keep privateUsenetCache warm (< 10 min).
  pubReturnsLate = true;
  db.scrapes.record(idExp, 0, Date.now() - 6 * 60_000);
  const callsBeforeExp = pubCalls;
  const t2 = performance.now();
  const duringRefresh = await findTorrents('movie', idExp, { db, sources: [pubSrc, newznabSrc], user: userExp, previewMs: 1100 });
  assert.ok(performance.now() - t2 <= 500, 'repeat during background refresh must stay <= 500ms');
  assert.equal(duringRefresh.usenet?.length, 2);
  assert.ok(pubCalls > callsBeforeExp, 'expired public-empty window must trigger background refresh');
  await duringRefresh.complete;
  assert.equal(db.torrents.listForStremId(idExp).length, 1);
  assert.equal(db.torrents.listForStremId(idExp)[0].infoHash, latePub.infoHash);
});

test('300ms delayed preferred German Newznab returns <= 500ms without dropping German stream', async (t) => {
  quiet(t);
  clearNewznabCache();
  clearPrivateUsenetCache();
  resetTorboxSearchState();
  adminSaveIndexers({ newznab: [{ name: 'Pref300', url: 'https://pref-300.invalid/api', apiKey: 'k' }] });
  t.after(() => {
    clearNewznabCache();
    clearPrivateUsenetCache();
    adminSaveIndexers({ newznab: [], torznab: [] });
  });

  const db = getDb();
  const id = 'tt9910300';
  const enRows = [1, 2, 3].map((i) => ({ infoHash: hash(String(i)), title: `PrefShow.2025.1080p.English.G${i}.mkv`, size: 1e9, seeders: 10 }));
  db.torrents.saveForStremId(id, enRows);
  db.scrapes.record(id, enRows.length);
  const nzbDe = { url: 'https://pref-300.invalid/dl/de.nzb', title: 'PrefShow.2025.2160p.German.NZB.mkv', size: 2e9 };

  globalThis.fetch = async (input) => {
    const u = String(input);
    if (/cinemeta/.test(u)) return new Response(JSON.stringify({ meta: { name: 'PrefShow', year: 2025 } }), { headers: { 'content-type': 'application/json' } });
    if (/pref-300\.invalid\/api/.test(u)) { await wait(300); return new Response(nzbXml([nzbDe]), { headers: { 'content-type': 'application/xml' } }); }
    if (/downloads\/search/.test(u)) { await wait(20); return new Response(JSON.stringify({ success: true, data: [] }), { headers: { 'content-type': 'application/json' } }); }
    if (/usenet\/checkcached/.test(u)) {
      await wait(20);
      return new Response(JSON.stringify({ success: true, data: [{ hash: md5(nzbDe.url), files: [{ id: 1, name: nzbDe.title, size: nzbDe.size }] }] }), { headers: { 'content-type': 'application/json' } });
    }
    if (/torrents\/checkcached/.test(u)) {
      await wait(20);
      return new Response(JSON.stringify({ data: enRows.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) }), { headers: { 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 404 });
  };
  t.after(() => { globalThis.fetch = NATIVE_FETCH; });

  const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'pref-300-key', disableUncached: true, preferredLang: ['german'] });
  const t0 = performance.now();
  const res = await getStreams({ type: 'movie', id, cfg, baseUrl: 'https://test.invalid' });
  const ms = performance.now() - t0;
  assert.ok(ms <= 500, `300ms delayed preferred German NZB took ${Math.round(ms)}ms (> 500ms)`);
  assert.ok(res.some((s) => s.behaviorHints?.filename === nzbDe.title));
});

