// Phase 6: anime (Kitsu ids), template preview, per-source health.
process.env.DB_PATH ??= ':memory:';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { kitsuToImdb, isKitsuId } from './kitsu.js';
import { renderPreview } from './pipeline/preview.js';
import { inc } from './metrics.js';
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

const kitsuMeta = {
  meta: {
    id: 'kitsu:11061',
    type: 'series',
    imdb_id: 'tt2560140',
    videos: [
      { id: 'kitsu:11061:1', episode: 1, imdbSeason: 1, imdbEpisode: 1 },
      { id: 'kitsu:11061:26', episode: 26, imdbSeason: 2, imdbEpisode: 1, imdb_id: 'tt2560140' },
    ],
  },
};

test('kitsu ids map to IMDb season/episode', async (t) => {
  quiet(t);
  assert.equal(isKitsuId('kitsu:11061:26'), true);
  assert.equal(isKitsuId('kitsu:abc'), false);
  const mock = mockFetch([
    [/meta\/series\/kitsu:11061\.json/, () => kitsuMeta],
    [/meta\/series\/kitsu:7442\.json/, () => ({ meta: { type: 'movie', imdb_id: 'tt5311514', videos: [{ id: 'kitsu:7442' }] } })],
    [/kitsu:999/, () => ({ meta: { type: 'series', videos: [] } })],
  ]);
  t.after(() => mock.restore());
  assert.deepEqual(await kitsuToImdb('kitsu:11061:26'), { type: 'series', id: 'tt2560140:2:1' });
  assert.deepEqual(await kitsuToImdb('kitsu:11061:1'), { type: 'series', id: 'tt2560140:1:1' });
  assert.deepEqual(await kitsuToImdb('kitsu:7442'), { type: 'movie', id: 'tt5311514' });
  assert.equal(await kitsuToImdb('kitsu:999:1'), null, 'no IMDb mapping');
  assert.equal(await kitsuToImdb('kitsu:11061'), null, 'series without an episode');
});

test('stream route accepts kitsu ids and builds an IMDb episode resolve link', async (t) => {
  quiet(t);
  const mock = mockFetch([
    [/meta\/series\/kitsu:11062\.json/, () => ({ meta: { ...kitsuMeta.meta, id: 'kitsu:11062', imdb_id: 'tt9600001', videos: [{ id: 'kitsu:11062:3', episode: 3, imdbSeason: 1, imdbEpisode: 3 }] } })],
    [/cinemeta/, () => ({ meta: { name: 'Anime Show' } })],
    [/torrentio.*tt9600001%3A1%3A3|torrentio.*tt9600001:1:3/, () => ({ streams: [{ infoHash: hash('a'), title: 'x\n👤 9 💾 1 GB', behaviorHints: { filename: 'Anime.Show.S01E03.1080p.mkv' } }] })],
  ]);
  t.after(() => mock.restore());
  const token = encodeConfig({ provider: 'realdebrid', providerKey: 'rd-anime-key' });
  const body = await realFetch(`${base}/${token}/stream/series/kitsu%3A11062%3A3.json`).then((r) => r.json());
  assert.equal(body.streams.length, 1);
  assert.ok(body.streams[0].url.endsWith(`/${hash('a')}/1/3?id=tt9600001%3A1%3A3`));
  const none = await realFetch(`${base}/${token}/stream/anime/notkitsu.json`).then((r) => r.json());
  assert.deepEqual(none.streams, []);
});

test('template preview renders sample streams; empty templates give the default look', async () => {
  const [a, b] = renderPreview({ nameTemplate: '{provider}{cached} {res}', titleTemplate: '{title}\\n[👤 {seeders}] {langs}[ · Hindi {hindi}]' });
  assert.equal(a.name, 'TB⚡ 4K');
  assert.match(a.title, /Hindi Original$/);
  assert.ok(!a.title.includes('👤'), 'cached sample hides seeders');
  assert.match(b.title, /👤 87 🇬🇧🇮🇳 · Hindi Dual$/);
  const def = renderPreview({});
  assert.match(def[0].name, /^\[TB ⚡\]/);
  const res = await realFetch(`${base}/api/preview`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ nameTemplate: '<b>{res}</b>' }) }).then((r) => r.json());
  assert.equal(res.streams[0].name, '<b>4K</b>', 'returned as plain text; the page renders it as text, not HTML');
});

test('/health reports each source as ok, degraded or down', async () => {
  inc('source.healthtest-good.ok', 10);
  inc('source.healthtest-bad.fail', 9);
  inc('source.healthtest-bad.ok', 1);
  inc('source.healthtest-meh.ok', 6);
  inc('source.healthtest-meh.fail', 4);
  const h = await realFetch(`${base}/health`).then((r) => r.json());
  assert.equal(h.sources['healthtest-good'].status, 'ok');
  assert.equal(h.sources['healthtest-bad'].status, 'down');
  assert.equal(h.sources['healthtest-meh'].status, 'degraded');
});
