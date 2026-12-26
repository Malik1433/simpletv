// Unit tests for the pipeline stages and the source plugin registry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildContext, findTorrents, mergeResults, SOURCES } from './sources/index.js';
import { limitPerResolution } from './pipeline/limit.js';
import { applyFilters } from './pipeline/filter.js';
import { enrich } from './pipeline/enrich.js';
import { normalizeConfig } from './config.js';
import { mockFetch, quiet, hash } from './test/fetch-mock.js';

test('buildContext prepares movie and series queries', () => {
  const m = buildContext('movie', 'tt1', { name: 'Pushpa: The Rule - Part 2', year: '2024-12-05' });
  assert.deepEqual(m.movieQueries, ['Pushpa The Rule Part 2 2024', 'Pushpa 2 2024']);
  const s = buildContext('series', 'tt2:1:9', { name: 'Show' });
  assert.equal(s.episodeQuery, 'Show S01E09');
  assert.equal(s.seasonQuery, 'Show S01');
  assert.equal(s.season, '1');
  const none = buildContext('movie', 'tt3', null);
  assert.deepEqual(none.movieQueries, []);
});

test('every registered source has an id and returns tasks for both types', () => {
  const ids = SOURCES.map((s) => s.id);
  assert.deepEqual(ids, ['torrentio', 'zilean', 'yts', 'eztv', 'tpb', 'solidtorrents', 'knaben', 'torrentscsv', 'torznab', 'stremthru-torz', 'torrentsdb', 'peerflix', 'nyaa', 'therarbg', 'torrentdownloads', 'limetorrents', 'bitsearch', 'comet', 'torbox-search', 'newznab', 'addons']);
  for (const type of ['movie', 'series']) {
    const ctx = buildContext(type, type === 'movie' ? 'tt1' : 'tt1:1:1', { name: 'X', year: 2020 });
    for (const s of SOURCES) {
      const tasks = s.tasks(ctx);
      assert.ok(Array.isArray(tasks), `${s.id} ${type}`);
      for (const t of tasks) assert.equal(typeof t.run, 'function');
    }
  }
});

test('findTorrents accepts a custom source list (plugin seam)', async (t) => {
  quiet(t);
  const mock = mockFetch([[/cinemeta/, () => ({ meta: { name: 'Plug' } })]]);
  t.after(() => mock.restore());
  const fake = {
    id: 'fake',
    tasks: (ctx) => [
      { label: 'ok', run: async () => [{ infoHash: hash('a'), title: `${ctx.name} 1080p`, size: 1, seeders: 2, source: 'Fake' }] },
      { label: 'bad', run: async () => { throw new Error('nope'); } },
    ],
  };
  const { torrents } = await findTorrents('movie', 'tt9300001', { sources: [fake] });
  assert.deepEqual(torrents.map((x) => x.source), ['Fake']);
});

test('mergeResults: first copy wins on equal seeders', () => {
  const ctx = buildContext('movie', 'tt1', null);
  const out = mergeResults(
    [
      { infoHash: hash('a'), title: 'A', seeders: 5, source: 'One' },
      { infoHash: hash('a'), title: 'A', seeders: 5, source: 'Two' },
    ],
    ctx,
  );
  assert.equal(out[0].source, 'One');
});

test('applyFilters and limitPerResolution are independent stages', () => {
  const cfg = normalizeConfig({ resolutions: ['1080p'], excludedQualities: ['CAM'] });
  const s = (resolution, quality) => ({ resolution, quality, size: 1, cached: null });
  assert.equal(applyFilters([s('1080p', 'CAM'), s('1080p', null), s('720p', null)], cfg).length, 1);
  assert.equal(limitPerResolution([s('1080p'), s('1080p'), s('720p')], 1).length, 2);
  assert.equal(limitPerResolution([s('1080p'), s('1080p')], 0).length, 2);
});

test('enrich marks title-level season packs without filesMap and hideLineAudio filters German LD/MD dubs', () => {
  const rows = enrich([
    { infoHash: hash('a'), title: 'Money Heist S01-S03 2160p WEB-DL', size: 300 * 1024 ** 3, seeders: 10 },
    { infoHash: hash('b'), title: 'Dark.S01E01.German.LD.1080p.WEB-DL.mkv', size: 2 * 1024 ** 3, seeders: 5 },
    { infoHash: hash('c'), title: 'Dark.S01E01.German.DL.1080p.WEB-DL.mkv', size: 2 * 1024 ** 3, seeders: 5 },
  ], { season: '1', episode: '1', runtimeMin: 60 });

  assert.equal(rows[0].isPack, true);
  assert.equal(rows[0].bitrateMbps, 0);
  assert.equal(rows[1].isPack, false);
  assert.equal(rows[1].german?.kind, 'line');

  const noPacks = applyFilters(rows, normalizeConfig({ excludePacks: true, resolutions: ['4k', '1080p'] }), { isEpisode: true });
  assert.deepEqual(noPacks.map((r) => r.infoHash), [hash('b'), hash('c')]);

  const noLine = applyFilters(rows, normalizeConfig({ hideLineAudio: true, resolutions: ['4k', '1080p'] }), { isEpisode: true });
  assert.deepEqual(noLine.map((r) => r.infoHash), [hash('a'), hash('c')]);

  const [fromPack] = enrich([{
    infoHash: hash('d'),
    title: 'Attack on Titan - Episode 01.mkv',
    releaseTitle: 'Attack on Titan S01-S04 Complete [Batch]',
    size: 131 * 1024 ** 3,
    seeders: 12,
  }], { season: '1', episode: '1', runtimeMin: 25 });
  assert.equal(fromPack.isPack, true);
  assert.equal(fromPack.bitrateMbps, 0);
});


