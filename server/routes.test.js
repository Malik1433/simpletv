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
  assert.equal(plain.id, 'community.debridcore');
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
    [/torrents\/myitem\?id=2/, () => ({ data: { id: 2, download_finished: false } })],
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

  const pending = await get(`/resolve/${cfg({ disableUncached: true })}/${hash('c')}/1/2`);
  assert.equal(pending.status, 503);
  assert.equal(mock.calls.find(c => /createtorrent/.test(c.url)).init.body.get('add_only_if_cached'), 'true');
  assert.match(await pending.text(), /preparing the cached file/);
});

test('non-empty stream results retain private client caching', async (t) => {
  quiet(t);
  const mock = mockFetch([
    [/cinemeta/, () => ({ meta: { name: 'Example' } })],
    [/torrentio/, () => ({ streams: [{ infoHash: hash('e'), title: 'Example 1080p' }] })],
    [/checkcached/, () => ({ data: [] })],
  ]);
  t.after(() => mock.restore());
  const res = await get(`/${cfg()}/stream/movie/tt9200022.json`);
  assert.equal((await res.json()).streams.length, 1);
  assert.equal(res.headers.get('cache-control'), 'private, max-age=300');
});

test('new resolve links recheck metadata, refuse wrong title and reject missing episode before provider calls', async t => {
  quiet(t);
  const h = hash('f');
  const mock = mockFetch([
    [/cinemeta.*series/, () => ({ meta: { name: 'From', videos: [{ season: 1, episode: 10 }] } })],
    [/cinemeta.*movie/, () => ({ meta: { name: 'Correct Film', year: '2024' } })],
    [/mylist/, () => ({ data: [{ id: 33, hash: h, download_finished: true, files: [{ id: 1, name: 'Wrong Film 2024.mkv' }] }] })],
    [/requestdl/, () => ({ data: 'https://example.test/invalid' })],
  ]);
  t.after(() => mock.restore());
  assert.equal((await get(`/resolve/${cfg({providerKey:'unique-test-missing'})}/${h}/1/11?id=tt9813792%3A1%3A11`)).status,404);
  assert.equal(mock.urls(/mylist/).length,0);
  assert.equal((await get(`/resolve/${cfg({providerKey:'unique-test-wrong'})}/${h}?id=tt123456789`)).status,422);
  assert.equal(mock.urls(/requestdl/).length,0);
});

test('metadata failures return no streams and recover on the next request', async t => {
  quiet(t);
  let available = false;
  const mock = mockFetch([
    [/cinemeta/, () => ({ meta: available ? {name:'Example'} : null })],
    [/torrentio/, () => ({ streams: [{ infoHash: hash('c'), title:'Example 1080p' }] })],
    [/checkcached/, () => ({ data: [] })],
  ]);
  t.after(() => mock.restore());
  const path = `/${cfg({providerKey:'metadata-retry-test'})}/stream/movie/tt9234567.json`;
  assert.deepEqual(await (await get(path)).json(), {streams:[]});
  assert.equal(mock.urls(/torrentio/).length,0);
  available=true;
  assert.equal((await (await get(path)).json()).streams.length,1);
});

test('large private lists negotiate gzip without changing the JSON or private cache policy', async t => {
  quiet(t);
  const mock=mockFetch([
    [/cinemeta/,()=>({meta:{name:'Example'}})],
    [/torrentio/,()=>({streams:Array.from({length:12},(_,i)=>({infoHash:hash(i.toString(16)),title:'Example 1080p Group'+i}))})],
    [/checkcached/,()=>({data:[]})],
    [/search-api/,()=>({success:true,data:{torrents:[]}})],
  ]);
  t.after(()=>mock.restore());
  const path='/'+cfg({providerKey:'zip-user'})+'/stream/movie/tt881122.json';
  const zip=await get(path,{'accept-encoding':'gzip'});
  assert.equal(zip.headers.get('content-encoding'),'gzip');
  assert.match(zip.headers.get('vary'),/Accept-Encoding/i);
  assert.match(zip.headers.get('cache-control'),/private/);
  const plain=await get(path,{'accept-encoding':'identity'});
  assert.equal(plain.headers.get('content-encoding'),null);
  const list=await zip.json();
  assert.equal(list.streams.length,12);
  assert.deepEqual(list,await plain.json());
});

test('TorBox cached-only never returns an unconfirmed file during a cache API outage',async t=>{
  quiet(t);
  const mock=mockFetch([
    [/cinemeta/,()=>({meta:{name:'Example'}})],
    [/torrentio/,()=>({streams:[{infoHash:hash('d'),title:'Example 1080p'}]})],
    [/checkcached/,()=>{throw Error('offline');}],
    [/search-api/,()=>({success:true,data:{torrents:[]}})],
  ]);
  t.after(()=>mock.restore());
  const path='/'+cfg({providerKey:'strict-user',disableUncached:true})+'/stream/movie/tt881123.json';
  assert.deepEqual(await (await get(path)).json(),{streams:[]});
  assert.equal(mock.urls(/createtorrent/).length,0);
});

test('TV playback route can only prepare cached TorBox files and still checks episode identity', async t => {
  quiet(t);
  const h = hash('b');
  const token = cfg({ providerKey: 'playback-only', disableUncached: false });
  const mock = mockFetch([
    [/cinemeta/, () => ({ meta: { name: 'Example Show' } })],
    [/mylist/, () => ({data:[]})],
    [/createtorrent/, () => ({data:{torrent_id:5}})],
    [/myitem/, () => ({data:{id:5, hash:h, download_finished:true, files:[
      {id:2,name:'Example.Show.S01E02.mkv',size:9000},
      {id:1,name:'Example.Show.S01E01.mkv',size:3000},
    ]}})],
    [/requestdl/, () => ({data:'https://cdn.example/episode'})],
  ]);
  t.after(() => mock.restore());
  const path = '/playback/' + token + '/' + h + '/1/1';
  assert.equal((await get(path)).status,400);
  assert.equal((await get(path+'?id=tt1234567:1:2')).status,400);
  assert.equal((await get(path+'?id=tt1234567:1:1')).status,302);
  assert.equal(mock.calls.find(c => /createtorrent/.test(c.url)).init.body.get('add_only_if_cached'),'true');
  assert.match(mock.urls(/requestdl/)[0],/file_id=1\b/);
});
