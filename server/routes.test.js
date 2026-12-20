process.env.DB_PATH = ':memory:';
// Characterization tests for the HTTP routes Stremio calls.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { encodeConfig } from './config.js';
import { mockFetch, quiet, hash } from './test/fetch-mock.js';

const realFetch = globalThis.fetch;
let server;
let base;

before(async () => {
  const { app } = await import('./index.js');
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const get = (path, headers = {}) => realFetch(base + path, { redirect: 'manual', headers });
const cfg = (o) => encodeConfig({ provider: 'torbox', providerKey: 'tb-key-routes', ...o });

test('manifest: unconfigured asks for configuration, configured does not', async () => {
  const plain = await (await get('/manifest.json')).json();
  assert.equal(plain.id, 'community.simpletv');
  assert.deepEqual(plain.resources, ['stream']);
  assert.deepEqual(plain.types, ['movie', 'series']);
  assert.deepEqual(plain.idPrefixes, ['tt', 'kitsu']);
  assert.deepEqual(plain.catalogs, []);
  assert.deepEqual(plain.behaviorHints, { configurable: true, configurationRequired: true });
  assert.equal(plain.logo, `${base}/logo.svg`);

  const configured = await (await get(`/${cfg()}/manifest.json`)).json();
  assert.equal(configured.behaviorHints.configurationRequired, false);
  const broken = await (await get('/not-a-config/manifest.json')).json();
  assert.equal(broken.behaviorHints.configurationRequired, true);
});

test('stream: bad config, bad type or non-IMDb id return an empty list', async (t) => {
  const mock = mockFetch([]);
  t.after(() => mock.restore());
  for (const path of [
    `/garbage/stream/movie/tt1.json`,
    `/${cfg()}/stream/tv/tt1.json`,
    `/${cfg()}/stream/movie/kitsu:1.json`,
  ]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.deepEqual(await res.json(), { streams: [] }, path);
  }
});

test('stream: empty lists are private and never stored', async (t) => {
  quiet(t);
  const mock = mockFetch([[/cinemeta/, () => ({ meta: null })]]);
  t.after(() => mock.restore());
  const res = await get(`/${cfg()}/stream/movie/tt9200001.json`);
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await res.json(), { streams: [] });
});

test('resolve: rejects bad hashes, redirects to the debrid link, 503 while not ready', async (t) => {
  quiet(t);
  assert.equal((await get(`/resolve/${cfg()}/xyz`)).status, 400);
  assert.equal((await get(`/resolve/garbage/${hash('a')}`)).status, 400);

  const ready = hash('b');
  const mock = mockFetch([
    [
      /torrents\/mylist\?bypass_cache=false/,
      () => ({ data: [{ id: 1, hash: ready, download_finished: true, files: [{ id: 4, name: 'M/Movie.mkv', size: 5 }] }] }),
    ],
    [/torrents\/requestdl/, () => ({ data: 'https://cdn.example/movie' })],
    [/torrents\/createtorrent/, () => ({ data: { torrent_id: 2 } })],
    [/torrents\/mylist\?id=2/, () => ({ data: { id: 2, download_finished: false } })],
  ]);
  t.after(() => mock.restore());

  const res = await get(`/resolve/${cfg()}/${ready.toUpperCase()}`, { 'x-real-ip': '198.51.100.7' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), 'https://cdn.example/movie');
  assert.match(mock.urls(/requestdl/)[0], /user_ip=198\.51\.100\.7/);

  // Same request again is served from the 10 minute resolve cache.
  const before = mock.calls.length;
  assert.equal((await get(`/resolve/${cfg()}/${ready}`, { 'x-real-ip': '198.51.100.7' })).status, 302);
  assert.equal(mock.calls.length, before);

  const metrics = await (await get('/metrics')).json();
  assert.equal(metrics.counters['resolve.requests'], 2);
  assert.equal(metrics.counters['resolve.ok'], 2);
  assert.equal(metrics.counters['resolve.cache_hit'], 1);
  assert.equal(metrics.latencyMs.resolve.count, 2);

  const pending = await get(`/resolve/${cfg()}/${hash('c')}/1/2`);
  assert.equal(pending.status, 503);
  assert.match(await pending.text(), /not cached yet/);
});

test('non-empty stream results retain private client caching', async (t) => {
  quiet(t);
  const mock = mockFetch([
    [/cinemeta/, () => ({ meta: null })],
    [/torrentio/, () => ({ streams: [{ infoHash: hash('e'), title: 'Example 1080p' }] })],
    [/checkcached/, () => ({ data: [] })],
  ]);
  t.after(() => mock.restore());
  const res = await get(`/${cfg()}/stream/movie/tt9200022.json`);
  assert.equal((await res.json()).streams.length, 1);
  assert.equal(res.headers.get('cache-control'), 'private, max-age=300');
});
