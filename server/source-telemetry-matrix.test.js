import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';

process.env.DB_PATH = ':memory:';
process.env.NODE_ENV = 'test';

import { quiet } from './test/fetch-mock.js';
import { app } from './index.js';
import { clearHttpCache } from './http.js';
import { inc, observe, resetMetrics, snapshot } from './metrics.js';
import { _setLookup } from './ssrf.js';
import { adminSaveIndexers } from './billing.js';
import { SOURCES, buildContext } from './sources/index.js';
import { resetHostGuards, settle } from './sources/util.js';
import torrentio from './sources/torrentio.js';
import torrentsdb from './sources/torrentsdb.js';
import torznab, { clearTorznabCache } from './sources/torznab.js';
import newznab, { clearNewznabCache } from './sources/newznab.js';
import torboxSearch, { resetTorboxSearchState } from './sources/torbox-search.js';
import addons from './sources/addons.js';
import { clearKnabenCache } from './sources/knaben.js';

const NATIVE_FETCH = globalThis.fetch;
const jsonResp = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const rss = (title = '', hash = '') =>
  `<?xml version="1.0"?><rss xmlns:torznab="http://torznab.com/schemas/2015/feed" xmlns:newznab="http://www.newznab.com/DTD/2010/feeds/attributes/" version="2.0"><channel>${title ? `<item><title>${title}</title><enclosure url="https://idx.invalid/get/1" length="1000" />${hash ? `<torznab:attr name="infohash" value="${hash}" />` : ''}</item>` : ''}</channel></rss>`;
const runSource = (src, ctx) => Promise.all(src.tasks(ctx).map((t) => settle(t.label, t.run, src.id)));

function setup(t) {
  quiet(t);
  resetMetrics();
  resetHostGuards();
  clearHttpCache();
  clearTorznabCache();
  clearNewznabCache();
  clearKnabenCache();
  resetTorboxSearchState();
  adminSaveIndexers({ torznab: [], newznab: [] });
  const prevFetch = globalThis.fetch;
  const prevMode = process.env.TORBOX_SEARCH_MODE;
  delete process.env.TORBOX_SEARCH_MODE;
  t.after(() => {
    globalThis.fetch = prevFetch;
    if (prevMode === undefined) delete process.env.TORBOX_SEARCH_MODE;
    else process.env.TORBOX_SEARCH_MODE = prevMode;
    _setLookup();
    clearHttpCache();
    clearTorznabCache();
    clearNewznabCache();
    clearKnabenCache();
    resetTorboxSearchState();
    adminSaveIndexers({ torznab: [], newznab: [] });
  });
}

function syntheticResponseFor(url) {
  const u = new URL(String(url));
  const h = u.hostname;
  if (h === 'torrentio.strem.fun' || h === 'comet.elfhosted.com' || h === 'torrentsdb.com' || h === 'addon.peerflix.mov' || h === 'addon-matrix.example') {
    return jsonResp({ streams: [] });
  }
  if (h === 'zileanfortheweebs.midnightignite.me') return jsonResp([]);
  if (h === 'movies-api.accel.li' || h === 'yts.lt' || h === 'yts.mx') return jsonResp({ status: 'ok', data: { movies: [] } });
  if (h === 'eztvx.to') return jsonResp({ torrents: [] });
  if (h === 'apibay.org') return jsonResp([]);
  if (h === 'solidtorrents.to') return jsonResp({ results: [] });
  if (h === 'api.knaben.org') return jsonResp({ hits: [] });
  if (h === 'torrents-csv.com') return jsonResp({ torrents: [] });
  if (h === 'therarbg.to') return jsonResp({ results: [] });
  if (h === 'nyaa.si' || h === 'www.torrentdownloads.pro' || h === 'www.limetorrents.fun') {
    return new Response('<?xml version="1.0"?><rss version="2.0"><channel></channel></rss>', { status: 200, headers: { 'content-type': 'application/xml' } });
  }
  if (h === 'bitsearch.eu') return new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } });
  if (h === 'stremthru.13377001.xyz') return jsonResp({ rss: { channel: { item: [] } } });
  if (h === 'tzn-matrix.invalid' || h === 'nzb-matrix.invalid') {
    return new Response(rss('MatrixFilm.2025.1080p.mkv', 'b'.repeat(40)), { status: 200, headers: { 'content-type': 'application/xml' } });
  }
  if (h === 'api.torbox.app' && u.pathname === '/v1/api/downloads/search') return jsonResp({ success: true, data: [] });
  return jsonResp({ error: `unexpected ${url}` }, 500);
}

test('P0: DOWN source stays DOWN after 24 cache hits with unchanged lastSuccessAt and recovers only on real HTTP successes', async (t) => {
  setup(t);
  let now = 50_000_000;
  t.mock.method(Date, 'now', () => now);
  const t0 = now;
  let actualHttp = 0;

  globalThis.fetch = async (input) => {
    actualHttp++;
    const u = String(input);
    if (u.includes('tt9990001') || u.includes('tt99901')) {
      return jsonResp({ streams: [{ infoHash: 'a'.repeat(40), title: 'Film.2025.1080p.mkv' }] }, 200);
    }
    return new Response('upstream error', { status: 503 });
  };

  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  // 1 real 200 at t0 + 4 distinct 503s -> DOWN (5 upstream samples)
  await runSource(torrentio, { type: 'movie', id: 'tt9990001' });
  for (let i = 2; i <= 5; i++) {
    now += 1000;
    await runSource(torrentio, { type: 'movie', id: `tt999000${i}` });
  }
  assert.equal(actualHttp, 5);
  let h = await NATIVE_FETCH(`${base}/health`).then((r) => r.json());
  assert.equal(h.sources.torrentio.status, 'down');
  assert.equal(h.sources.torrentio.samples, 5);
  assert.equal(h.sources.torrentio.upstream.ok, 1);
  assert.equal(h.sources.torrentio.upstream.fail, 4);
  assert.equal(h.sources.torrentio.lastSuccessAt, new Date(t0).toISOString());

  // 24 cache hits 60s later MUST keep status DOWN, samples 5, and lastSuccessAt at t0
  now += 60_000;
  for (let i = 0; i < 24; i++) {
    await runSource(torrentio, { type: 'movie', id: 'tt9990001' });
  }
  assert.equal(actualHttp, 5, 'cache hits must make zero HTTP requests');
  h = await NATIVE_FETCH(`${base}/health`).then((r) => r.json());
  assert.equal(h.sources.torrentio.status, 'down', 'cache hits must never manufacture recovery');
  assert.equal(h.sources.torrentio.samples, 5);
  assert.equal(h.sources.torrentio.upstream.ok, 1);
  assert.equal(h.sources.torrentio.upstream.fail, 4);
  assert.equal(h.sources.torrentio.upstream.cacheHits, 24);
  assert.equal(h.sources.torrentio.logical.ok, 25);
  assert.equal(h.sources.torrentio.logical.fail, 4);
  assert.equal(h.sources.torrentio.lastSuccessAt, new Date(t0).toISOString(), 'cache hits must not update upstream lastSuccessAt');

  // 25 real uncached HTTP 200 successes -> genuine recovery to OK
  const recoverAt = now + 60_000;
  now = recoverAt;
  for (let i = 0; i < 25; i++) {
    await runSource(torrentio, { type: 'movie', id: `tt99901${String(i).padStart(2, '0')}` });
  }
  assert.equal(actualHttp, 30);
  h = await NATIVE_FETCH(`${base}/health`).then((r) => r.json());
  assert.equal(h.sources.torrentio.status, 'ok');
  assert.equal(h.sources.torrentio.samples, 30);
  assert.equal(h.sources.torrentio.upstream.ok, 26);
  assert.equal(h.sources.torrentio.upstream.fail, 4);
  assert.equal(h.sources.torrentio.lastSuccessAt, new Date(recoverAt).toISOString());
});

test('P1: all 7 independently reproduced cross-source HTTP discrepancies match actual fetches 1:1', async (t) => {
  setup(t);

  // 1. Torrentio cached sequential (1 HTTP / 1 attempt / 4 cache hits / 5 logical ok)
  let f = 0;
  globalThis.fetch = async () => { f++; return jsonResp({ streams: [] }); };
  for (let i = 0; i < 5; i++) await runSource(torrentio, { type: 'movie', id: 'tt9991001' });
  let m = snapshot();
  assert.equal(f, 1);
  assert.equal(m.counters['source.torrentio.attempts'], 1);
  assert.equal(m.counters['source.torrentio.cache_hit'], 4);
  assert.equal(m.counters['source.torrentio.ok'], 5);
  assert.equal(m.latencyMs['source.torrentio.upstream'].count, 1);

  // 2. TorrentsDB cached sequential (1 HTTP / 1 attempt / 4 cache hits / 5 logical ok)
  resetMetrics(); resetHostGuards(); f = 0;
  for (let i = 0; i < 5; i++) await runSource(torrentsdb, { type: 'movie', id: 'tt9991002' });
  m = snapshot();
  assert.equal(f, 1);
  assert.equal(m.counters['source.torrentsdb.attempts'], 1);
  assert.equal(m.counters['source.torrentsdb.cache_hit'], 4);
  assert.equal(m.counters['source.torrentsdb.ok'], 5);
  assert.equal(m.latencyMs['source.torrentsdb.upstream'].count, 1);

  // 3. Torrentio concurrent (1, 5, 20, 50 concurrent identical requests)
  for (const [idx, n] of [1, 5, 20, 50].entries()) {
    resetMetrics(); f = 0;
    globalThis.fetch = async () => { f++; await wait(40); return jsonResp({ streams: [] }); };
    await Promise.all(Array.from({ length: n }, () => runSource(torrentio, { type: 'movie', id: `tt999103${idx}` })));
    m = snapshot();
    assert.equal(f, 1, `Torrentio N=${n}: expected 1 HTTP call`);
    assert.equal(m.counters['source.torrentio.attempts'], 1, `Torrentio N=${n}: expected 1 attempt`);
    assert.equal(m.counters['source.torrentio.coalesced'] || 0, n - 1, `Torrentio N=${n}: coalesced mismatch`);
    assert.equal(m.counters['source.torrentio.ok'], n, `Torrentio N=${n}: logical ok mismatch`);
    assert.equal(m.latencyMs['source.torrentio.upstream'].count, 1);
    assert.equal(m.latencyMs['source.torrentio.coalesced']?.count || 0, n - 1);
  }

  // 4. Torznab search fallback (2 HTTP / 2 attempts)
  resetMetrics();
  adminSaveIndexers({ torznab: [{ name: 'Tzn', url: 'https://tzn-b.invalid/api', apiKey: 'k' }], newznab: [] });
  f = 0;
  globalThis.fetch = async () => { f++; return new Response(rss('', ''), { status: 200 }); };
  await runSource(torznab, { type: 'movie', imdbId: 'tt9991004', name: 'FallbackFilm', movieQueries: ['FallbackFilm 2025'] });
  m = snapshot();
  assert.equal(f, 2);
  assert.equal(m.counters['source.torznab.attempts'], 2);
  assert.equal(m.latencyMs['source.torznab.upstream'].count, 2);

  // 5. Torznab cached ID + fresh search (1 HTTP / 1 attempt / 1 cache hit)
  resetMetrics(); f = 0;
  await runSource(torznab, { type: 'movie', imdbId: 'tt9991004', name: 'FallbackFilm', movieQueries: ['FreshQuery 2025'] });
  m = snapshot();
  assert.equal(f, 1);
  assert.equal(m.counters['source.torznab.attempts'], 1);
  assert.equal(m.counters['source.torznab.cache_hit'], 1);
  assert.equal(m.latencyMs['source.torznab.upstream'].count, 1);

  // 6. Newznab series partial failure (ep fails at 15ms, season finishes late at 120ms -> still 2 attempts, zero added latency)
  resetMetrics(); resetHostGuards(); clearNewznabCache();
  adminSaveIndexers({ torznab: [], newznab: [{ name: 'NzbP', url: 'https://nzbp-b.invalid/api', apiKey: 'k' }] });
  f = 0;
  globalThis.fetch = async (u) => {
    f++;
    const p = new URL(String(u));
    if (p.searchParams.has('ep')) { await wait(15); return new Response('err', { status: 500 }); }
    await wait(120); return new Response(rss('Show.S01E01.1080p.mkv'), { status: 200 });
  };
  const tStart = performance.now();
  await runSource(newznab, { type: 'series', imdbId: 'tt9991006', season: 1, episode: 1, name: 'Show', user: { usenetEnabled: true } });
  const elapsed = performance.now() - tStart;
  assert.ok(elapsed < 100, `early reject must not wait for slower sibling (took ${Math.round(elapsed)}ms)`);
  await wait(160);
  m = snapshot();
  assert.equal(f, 2);
  assert.equal(m.counters['source.newznab.attempts'], 2);
  assert.equal(m.counters['source.newznab.upstream_fail'], 1);
  assert.equal(m.counters['source.newznab.upstream_ok'], 1);
  assert.equal(m.latencyMs['source.newznab.upstream'].count, 2);

  // 7. TorBox opt-in global mode (2 parallel HTTP / 2 attempts), plus early-reject partial failure
  resetMetrics(); resetTorboxSearchState();
  process.env.TORBOX_SEARCH_MODE = 'global';
  f = 0;
  globalThis.fetch = async (u) => {
    f++;
    if (String(u).includes('/usenet/')) return jsonResp({ success: true, data: { nzbs: [] } });
    return jsonResp({ success: true, data: { torrents: [] } });
  };
  await runSource(torboxSearch, { type: 'movie', imdbId: 'tt9991007', name: 'TbFilm', user: { provider: 'torbox', key: 'k-glob', usenetEnabled: true } });
  m = snapshot();
  assert.equal(f, 2);
  assert.equal(m.counters['source.torbox-search.attempts'], 2);
  assert.equal(m.counters['source.torbox-search.upstream_ok'], 2);
  assert.equal(m.latencyMs['source.torbox-search.upstream'].count, 2);

  // Early-reject partial failure in global mode (torrents fails fast at 15ms, usenet finishes at 120ms)
  resetMetrics(); resetTorboxSearchState(); f = 0;
  globalThis.fetch = async (u) => {
    f++;
    if (String(u).includes('/usenet/')) { await wait(120); return jsonResp({ success: true, data: { nzbs: [] } }); }
    await wait(15); return jsonResp({ error: 'boom' }, 503);
  };
  const gStart = performance.now();
  await runSource(torboxSearch, { type: 'movie', imdbId: 'tt9991008', name: 'TbFilm2', user: { provider: 'torbox', key: 'k-glob2', usenetEnabled: true } });
  const gElapsed = performance.now() - gStart;
  assert.ok(gElapsed < 100, `global early reject must not block on slower sibling (${Math.round(gElapsed)}ms)`);
  await wait(160);
  m = snapshot();
  assert.equal(f, 2);
  assert.equal(m.counters['source.torbox-search.attempts'], 2);
  assert.equal(m.counters['source.torbox-search.upstream_fail'], 1);
  assert.equal(m.counters['source.torbox-search.upstream_ok'], 1);
  assert.equal(m.latencyMs['source.torbox-search.upstream'].count, 2);
});

test('P1: no-HTTP logical tasks, validation, parse, rate-limit, and 500-sample ring buffer stay cleanly separated', async (t) => {
  setup(t);
  _setLookup(async () => [{ address: '93.184.215.14', family: 4 }]);

  // 1. No-HTTP logical task never synthesizes upstream attempts
  await settle('noop-src', async () => [], 'noop-src');
  let m = snapshot();
  assert.equal(m.counters['source.noop-src.ok'], 1);
  assert.equal(m.counters['source.noop-src.attempts'] || 0, 0);
  assert.equal(m.latencyMs['source.noop-src.upstream']?.count || 0, 0);

  // 2. Unsafe addon URL -> validation_error, 0 HTTP, 0 attempts
  let f = 0;
  globalThis.fetch = async () => { f++; return new Response('not-json', { status: 200 }); };
  await runSource(addons, { type: 'movie', id: 'tt9992001', user: { addons: ['http://127.0.0.1:9999'] } });
  m = snapshot();
  assert.equal(f, 0);
  assert.equal(m.counters['source.addons.attempts'] || 0, 0);
  assert.equal(m.counters['source.addons.validation_error'], 1);

  // 3. Invalid JSON from addon -> 1 HTTP, 1 attempt, 1 parse_error
  await runSource(addons, { type: 'movie', id: 'tt9992002', user: { addons: ['https://bad-json.example'] } });
  m = snapshot();
  assert.equal(f, 1);
  assert.equal(m.counters['source.addons.attempts'], 1);
  assert.equal(m.counters['source.addons.parse_error'], 1);

  // 4. TorBox local provider error / invalid response -> 1 HTTP, 1 attempt, 1 parse_error
  resetMetrics(); resetTorboxSearchState(); f = 0;
  globalThis.fetch = async () => { f++; return jsonResp({ success: false }); };
  await runSource(torboxSearch, { type: 'movie', imdbId: 'tt9992003', name: 'BadTb', user: { provider: 'torbox', key: 'k-bad' } });
  m = snapshot();
  assert.equal(f, 1);
  assert.equal(m.counters['source.torbox-search.attempts'], 1);
  assert.equal(m.counters['source.torbox-search.parse_error'], 1);

  // 5. TorBox local rate limit -> 0 extra HTTP when throttled
  resetMetrics(); resetTorboxSearchState(); f = 0;
  globalThis.fetch = async () => { f++; return jsonResp({ success: true, data: [] }); };
  const tbKey = 'k-rate-limit-test';
  await Promise.all(Array.from({ length: 65 }, (_, i) =>
    runSource(torboxSearch, { type: 'movie', imdbId: `tt9993${String(i).padStart(3, '0')}`, name: `Rate${i}`, user: { provider: 'torbox', key: tbKey } })
  ));
  m = snapshot();
  assert.equal(f, 60, 'local limiter should permit exactly 60 requests');
  assert.equal(m.counters['source.torbox-search.attempts'], 60);
  assert.equal(m.counters['source.torbox-search.rate_limited'], 5);

  // 6. 500-sample histogram ring buffer limit on upstream latency
  resetMetrics();
  for (let i = 0; i < 530; i++) {
    inc('source.ring-src.attempts');
    inc('source.ring-src.upstream_ok');
    observe('source.ring-src.upstream', i);
  }
  m = snapshot();
  assert.equal(m.counters['source.ring-src.attempts'], 530);
  assert.equal(m.latencyMs['source.ring-src.upstream'].count, 500);
  assert.equal(m.latencyMs['source.ring-src.upstream'].max, 529);
});

test('P1: every registered source in SOURCES matches actual HTTP executions 1:1 on cold + warm repeat', async (t) => {
  setup(t);
  const prevComet = process.env.COMET_URL;
  process.env.COMET_URL = 'https://comet.elfhosted.com';
  t.after(() => {
    if (prevComet === undefined) delete process.env.COMET_URL;
    else process.env.COMET_URL = prevComet;
  });
  _setLookup(async () => [{ address: '93.184.215.14', family: 4 }]);
  adminSaveIndexers({
    torznab: [{ name: 'TznMat', url: 'https://tzn-matrix.invalid/api', apiKey: 'k1' }],
    newznab: [{ name: 'NzbMat', url: 'https://nzb-matrix.invalid/api', apiKey: 'k2' }],
  });
  const user = {
    provider: 'torbox',
    key: 'syn-matrix-tb-key',
    usenetEnabled: true,
    addons: ['https://addon-matrix.example'],
    userNewznab: [],
  };

  for (const src of SOURCES) {
    resetMetrics();
    resetHostGuards();
    clearHttpCache();
    clearTorznabCache();
    clearNewznabCache();
    clearKnabenCache();
    resetTorboxSearchState();

    let fetches = 0;
    globalThis.fetch = async (input) => {
      fetches++;
      return syntheticResponseFor(input);
    };

    const type = src.id === 'eztv' ? 'series' : 'movie';
    const id = src.id === 'eztv' ? 'tt9994001:1:1' : 'tt9994001';
    const ctx = buildContext(type, id, { name: 'MatrixFilm', year: 2025 }, user);

    await runSource(src, ctx);
    await runSource(src, ctx); // warm repeat

    const m = snapshot();
    const attempts = m.counters[`source.${src.id}.attempts`] || 0;
    const upOk = m.counters[`source.${src.id}.upstream_ok`] || 0;
    const upFail = m.counters[`source.${src.id}.upstream_fail`] || 0;
    const upSamples = m.latencyMs[`source.${src.id}.upstream`]?.count || 0;

    assert.ok(fetches > 0, `${src.id}: expected at least 1 synthetic HTTP fetch`);
    assert.equal(attempts, fetches, `${src.id}: attempts (${attempts}) must equal actual HTTP (${fetches})`);
    assert.equal(upOk + upFail, fetches, `${src.id}: upstream_ok+upstream_fail (${upOk + upFail}) must equal actual HTTP (${fetches})`);
    assert.equal(upSamples, fetches, `${src.id}: upstream latency samples (${upSamples}) must equal actual HTTP (${fetches})`);
  }
});
