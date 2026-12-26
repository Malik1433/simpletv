// Characterization tests for the debrid providers, with fetch mocked.
// Each TorBox test uses its own fake key because the provider caches per key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getProvider, PROVIDER_SHORT, NotReadyError } from './debrid.js';
import { mockFetch, hash } from './test/fetch-mock.js';

test('getProvider rejects unknown providers and short labels are stable', () => {
  assert.throws(() => getProvider('nope', 'k'), /Unsupported provider/);
  assert.deepEqual(PROVIDER_SHORT, {
    realdebrid: 'RD', alldebrid: 'AD', premiumize: 'PM', torbox: 'TB', debridlink: 'DL',
    easydebrid: 'ED', offcloud: 'OC', p2p: 'P2P',
  });
});

test('Real-Debrid, AllDebrid and Debrid-Link report unknown cache state without calling the API', async (t) => {
  const mock = mockFetch();
  t.after(() => mock.restore());
  for (const name of ['realdebrid', 'alldebrid', 'debridlink']) {
    const out = await getProvider(name, 'k').checkCached([hash('a')]);
    assert.equal(out.get(hash('a')), null, name);
  }
  assert.equal(mock.calls.length, 0);
});

test('Premiumize checkCached maps the response array and falls back to null on error', async (t) => {
  const mock = mockFetch([[/premiumize\.me\/api\/cache\/check/, () => ({ response: [true, false] })]]);
  t.after(() => mock.restore());
  const out = await getProvider('premiumize', 'pmkey').checkCached([hash('a'), hash('b')]);
  assert.equal(out.get(hash('a')), true);
  assert.equal(out.get(hash('b')), false);
  mock.restore();

  const failing = mockFetch([[/premiumize/, () => { throw new Error('down'); }]]);
  t.after(() => failing.restore());
  const out2 = await getProvider('premiumize', 'pmkey').checkCached([hash('c')]);
  assert.equal(out2.get(hash('c')), null);
});

test('TorBox checkCached: cached, uncached, file lists, and a 5 minute memory cache', async (t) => {
  const mock = mockFetch([
    [
      /api\.torbox\.app\/v1\/api\/torrents\/checkcached/,
      () => ({
        data: [
          { hash: hash('A'), files: [{ id: 3, name: 'Movie/Movie.2020.1080p.mkv', short_name: 'Movie.2020.1080p.mkv', size: '123' }] },
        ],
      }),
    ],
  ]);
  t.after(() => mock.restore());
  const tb = getProvider('torbox', 'tb-key-checkcached-1');
  const filesMap = new Map();
  const out = await tb.checkCached([hash('a'), hash('b')], filesMap);
  assert.equal(out.get(hash('a')), true);
  assert.equal(out.get(hash('b')), false);
  assert.deepEqual(filesMap.get(hash('a')), [{ id: 3, name: 'Movie.2020.1080p.mkv', path: 'Movie/Movie.2020.1080p.mkv', size: 123 }]);
  const [call] = mock.calls;
  assert.match(call.url, /hash=a{40},b{40}&format=list&list_files=true/);
  assert.equal(call.init.headers.authorization, 'Bearer tb-key-checkcached-1');

  // Second call is answered from memory.
  const again = await tb.checkCached([hash('a'), hash('b')], new Map());
  assert.equal(again.get(hash('a')), true);
  assert.equal(mock.calls.length, 1);
});

test('TorBox checkCached splits into chunks of 100 and reports null when TorBox fails', async (t) => {
  const mock = mockFetch([[/checkcached/, () => { throw new Error('boom'); }]]);
  t.after(() => mock.restore());
  const hashes = Array.from({ length: 150 }, (_, i) => i.toString(16).padStart(40, '0'));
  const out = await getProvider('torbox', 'tb-key-chunks-2').checkCached(hashes);
  assert.equal(mock.calls.length, 2);
  assert.equal(out.get(hashes[0]), null);
  assert.equal(out.get(hashes[149]), null);
});

test('TorBox resolve picks the requested episode and passes the viewer IP for the geo CDN', async (t) => {
  const H = hash('c');
  const mock = mockFetch([
    [
      /torrents\/mylist\?bypass_cache=false/,
      () => ({
        data: [
          {
            id: 7,
            hash: H.toUpperCase(),
            download_finished: true,
            files: [
              { id: 1, name: 'Show/Show.S01E02.mkv', short_name: 'Show.S01E02.mkv', size: 10 },
              { id: 2, name: 'Show/Show.S01E03.mkv', short_name: 'Show.S01E03.mkv', size: 20 },
            ],
          },
        ],
      }),
    ],
    [/torrents\/requestdl/, () => ({ data: 'https://cdn.example/file' })],
  ]);
  t.after(() => mock.restore());
  const url = await getProvider('torbox', 'tb-key-resolve-3').resolve(H, { season: 1, episode: 2, clientIp: '203.0.113.5' });
  assert.equal(url, 'https://cdn.example/file');
  const [dl] = mock.urls(/requestdl/);
  assert.match(dl, /torrent_id=7&file_id=1&user_ip=203\.0\.113\.5$/);
});

test('TorBox resolve adds an unknown torrent and reports "not ready" until it finishes', async (t) => {
  const mock = mockFetch([
    [/torrents\/mylist\?bypass_cache=false/, () => ({ data: [] })],
    [/torrents\/createtorrent/, () => ({ data: { torrent_id: 9 } })],
    [/torrents\/myitem\?id=9/, () => ({ data: { id: 9, download_finished: false, files: [] } })],
  ]);
  t.after(() => mock.restore());
  await assert.rejects(getProvider('torbox', 'tb-key-notready-4').resolve(hash('d'), {}), (err) => {
    assert.ok(err instanceof NotReadyError);
    assert.equal(err.code, 'NOT_READY');
    return true;
  });
  const create = mock.calls.find((c) => /createtorrent/.test(c.url));
  assert.equal(create.init.method, 'POST');
  assert.equal(create.init.body.get('add_only_if_cached'), 'false');
  assert.equal(create.init.body.get('magnet'), `magnet:?xt=urn:btih:${hash('d')}`);
});

test('Real-Debrid resolve unrestricts the link of an already downloaded torrent', async (t) => {
  const H = hash('e');
  const mock = mockFetch([
    [/real-debrid\.com\/rest\/1\.0\/torrents\?limit=100/, () => [{ id: 'R1', hash: H }]],
    [
      /torrents\/info\/R1/,
      () => ({ status: 'downloaded', files: [{ id: 1, path: '/Movie.mkv', bytes: 5, selected: 1 }], links: ['https://rd/link'] }),
    ],
    [/unrestrict\/link/, () => ({ download: 'https://rd/download' })],
  ]);
  t.after(() => mock.restore());
  assert.equal(await getProvider('realdebrid', 'rdkey').resolve(H, {}), 'https://rd/download');
});

test('AllDebrid resolve walks nested folders and unlocks the file link', async (t) => {
  const mock = mockFetch([
    [/v4\/magnet\/upload/, () => ({ status: 'success', data: { magnets: [{ id: 3, ready: true }] } })],
    [
      /v4\/magnet\/files/,
      () => ({ status: 'success', data: { magnets: [{ files: [{ n: 'Folder', e: [{ n: 'Movie.mkv', s: 5, l: 'https://ad/l' }] }] }] } }),
    ],
    [/v4\/link\/unlock/, () => ({ status: 'success', data: { link: 'https://ad/download' } })],
  ]);
  t.after(() => mock.restore());
  assert.equal(await getProvider('alldebrid', 'adkey').resolve(hash('f'), {}), 'https://ad/download');
  assert.match(mock.urls(/unlock/)[0], /agent=simpletv&link=https%3A%2F%2Fad%2Fl/);
});

test('Premiumize resolve returns the stream link of the best file', async (t) => {
  const mock = mockFetch([
    [
      /transfer\/directdl/,
      () => ({
        status: 'success',
        content: [
          { path: 'M/Movie.mkv', size: 50, stream_link: 'https://pm/stream' },
          { path: 'M/sample.mkv', size: 500, link: 'https://pm/sample' },
        ],
      }),
    ],
  ]);
  t.after(() => mock.restore());
  assert.equal(await getProvider('premiumize', 'pmkey').resolve(hash('1'), {}), 'https://pm/stream');
});

test('Debrid-Link resolve reports "not ready" while the file is still downloading', async (t) => {
  const mock = mockFetch([
    [/debrid-link\.com\/api\/v2\/seedbox\/add/, () => ({ value: { files: [{ name: 'Movie.mkv', size: 5, downloadUrl: 'u', downloadPercent: 50 }] } })],
  ]);
  t.after(() => mock.restore());
  await assert.rejects(getProvider('debridlink', 'dlkey').resolve(hash('2'), {}), NotReadyError);
});

test('TorBox refreshes stale list data without creating duplicates and rejects unrelated items', async t => {
  const h = hash('e');
  let reads = 0;
  const mock = mockFetch([
    [/mylist/, () => ({data:[{id:7,hash:h,download_finished:false}]})],
    [/myitem\?id=7&bypass_cache=true&files=true/, () => ({data:{
      id:7, hash: ++reads > 2 ? hash('f') : h, download_finished:true,
      files:reads === 1 ? [] : [{id:8,name:'Example.mkv',size:2000}],
    }})],
    [/requestdl/, () => ({data:'https://cdn.example/test'})],
  ]);
  t.after(() => mock.restore());
  assert.equal(await getProvider('torbox','stale-list').resolve(h,{disableUncached:true}),'https://cdn.example/test');
  assert.equal(reads,2);
  await assert.rejects(getProvider('torbox','different-item').resolve(h,{disableUncached:true}), /identity mismatch/);
  assert.equal(mock.urls(/createtorrent/).length,0);
  assert.equal(mock.urls(/requestdl/).length,1);
});

test('TorBox listLibrary returns finished torrents without ReferenceError', async (t) => {
  const h1 = hash('1');
  const h2 = hash('2');
  const mock = mockFetch([
    [/torrents\/mylist\?bypass_cache=false/, () => ({
      data: [
        { id: 10, hash: h1.toUpperCase(), name: 'Done.mkv', size: 1024, download_finished: true, files: [{ id: 1, name: 'Done.mkv', size: 1024 }] },
        { id: 11, hash: h2, name: 'Pending.mkv', size: 2048, download_finished: false, files: [] },
      ],
    })],
  ]);
  t.after(() => mock.restore());
  const items = await getProvider('torbox', 'tb-key-listlib-5').listLibrary();
  assert.deepEqual(items, [{ hash: h1, name: 'Done.mkv', size: 1024 }]);
});

