// Phase 1: correct file for an episode, richer parsing, dedupe, year guard,
// TorBox Search (per user) and the DB snapshot behaviour of findTorrents.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEncode, parseAudio, parseChannels, parseReleaseGroup, parseYears, pickFile } from './parse.js';
import { dedupe, fingerprint } from './pipeline/dedupe.js';
import { findTorrents, mergeResults } from './sources/index.js';
import torboxSearch from './sources/torbox-search.js';
import { openDb } from './db.js';
import { mockFetch, quiet, hash } from './test/fetch-mock.js';

const GB = 1024 ** 3;

test('parsers: codec, audio, channels, group, years', () => {
  assert.equal(parseEncode('Movie.2024.1080p.WEB-DL.x265-GRP'), 'HEVC');
  assert.equal(parseEncode('Movie 2024 H.264'), 'AVC');
  assert.equal(parseEncode('Movie.2024.AV1'), 'AV1');
  assert.equal(parseEncode('Movie 2024 1080p'), null);
  assert.deepEqual(parseAudio('Movie.2024.2160p.TrueHD.Atmos.7.1'), ['Atmos', 'TrueHD']);
  assert.deepEqual(parseAudio('Movie.2024.DDP5.1'), ['DD+']);
  assert.deepEqual(parseAudio('Movie 2024 AAC 2.0'), ['AAC']);
  assert.equal(parseChannels('Movie.DDP5.1.x264'), '5.1');
  assert.equal(parseChannels('Movie TrueHD 7.1 Atmos'), '7.1');
  assert.equal(parseChannels('Movie.2024.1080p'), null);
  assert.equal(parseReleaseGroup('Movie.2024.1080p.WEB-DL.x265-GROUPX.mkv'), 'GROUPX');
  assert.equal(parseReleaseGroup('Movie 2024 WEB-DL'), null);
  assert.equal(parseReleaseGroup('Movie.2024-1080p'), null);
  assert.deepEqual(parseYears('Blade Runner 2049 (2017) 1080p'), [2017]);
  assert.deepEqual(parseYears('Movie 1080p 2160p'), []);
});

test('pickFile strict: never plays a different episode', () => {
  const pack = [
    { name: 'Show.S01E01.mkv', size: 2 * GB },
    { name: 'Show.S01E02.mkv', size: 1 * GB },
  ];
  assert.equal(pickFile(pack, { season: 1, episode: 2, strict: true }).name, 'Show.S01E02.mkv');
  assert.equal(pickFile(pack, { season: 1, episode: 3, strict: true }), null, 'missing episode -> null');
  assert.equal(pickFile(pack, { season: 1, episode: 3 }).name, 'Show.S01E01.mkv', 'non-strict keeps old fallback');
  assert.equal(pickFile([{ name: 'Show.S01E05.mkv', size: GB }], { season: 1, episode: 6, strict: true }), null);
  assert.equal(pickFile([{ name: 'episode.mkv', size: GB }], { season: 1, episode: 6, strict: true }), null);
  assert.equal(pickFile([{ name: 'sample.mkv' }, { name: 'a.txt' }], { strict: true }), null);
});

test('dedupe keeps one copy per release: cached first, then seeders', () => {
  const a = { infoHash: hash('a'), title: 'Film.2024.1080p.WEB-DL.x264-G', size: 2 * GB, seeders: 900, cached: false };
  const b = { infoHash: hash('b'), title: 'Film 2024 1080p WEB-DL x264-G', size: 2 * GB + 1000, seeders: 5, cached: true };
  const c = { infoHash: hash('c'), title: 'Film.2024.2160p.WEB-DL.x265-G', size: 8 * GB, seeders: 50 };
  assert.equal(fingerprint(a), fingerprint(b));
  assert.deepEqual(dedupe([a, b, c]).map((t) => t.infoHash), [hash('b'), hash('c')]);
  const d = { ...a, infoHash: hash('d'), seeders: 1000 };
  assert.deepEqual(dedupe([a, d]).map((t) => t.infoHash), [hash('d')]);
});

test('mergeResults drops other-year movies from all sources', () => {
  const ctx = { type: 'movie', name: 'Dune', year: '2021' };
  const out = mergeResults(
    [
      { infoHash: hash('a'), title: 'Dune 2021 1080p', seeders: 1, source: 'TPB' },
      { infoHash: hash('b'), title: 'Dune 1984 1080p', seeders: 1, source: 'TPB' },
      { infoHash: hash('c'), title: 'Dune 1984 1080p', seeders: 1, source: 'TorBox' },
      { infoHash: hash('d'), title: 'Dune 1080p', seeders: 1, source: 'TPB' },
    ],
    ctx,
  );
  assert.deepEqual(out.map((t) => t.infoHash).sort(), [hash('a'), hash('d')]);
});

test('torbox-search: only for TorBox users, sends the key as Bearer and episode params', async (t) => {
  quiet(t);
  const prevMode = process.env.TORBOX_SEARCH_MODE;
  process.env.TORBOX_SEARCH_MODE = 'global';
  t.after(() => { if (prevMode === undefined) delete process.env.TORBOX_SEARCH_MODE; else process.env.TORBOX_SEARCH_MODE = prevMode; });
  assert.equal(torboxSearch.tasks({ user: { provider: 'realdebrid', key: 'x' } }).length, 0);
  assert.equal(torboxSearch.tasks({ user: null }).length, 0);
  const mock = mockFetch([
    [
      /search-api\.torbox\.app\/torrents\/imdb_id:tt9100001/,
      () => ({ success: true, data: { torrents: [{ hash: hash('A'), raw_title: 'Show S01E02 1080p', size: 10, last_known_seeders: 3, cached: true }, { title: 'no hash' }] } }),
    ],
  ]);
  t.after(() => mock.restore());
  const ctx = { type: 'series', imdbId: 'tt9100001', season: '1', episode: '2', user: { provider: 'torbox', key: 'fake-key-123456' } };
  const [task] = torboxSearch.tasks(ctx);
  const out = await task.run();
  assert.deepEqual(out, [{ infoHash: hash('a'), title: 'Show S01E02 1080p', size: 10, seeders: 3, source: 'TorBox', scope: 'user', tbCached: true }]);
  const { url, init } = mock.calls[0];
  assert.match(url, /season=1&episode=2/);
  assert.equal(init.headers.authorization, 'Bearer fake-key-123456');
});

function fakeSource(id, results, { perUser = false, delayMs = 0 } = {}) {
  const src = {
    id,
    perUser,
    calls: 0,
    tasks: () => [
      {
        label: id,
        run: async () => {
          src.calls++;
          if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
          return typeof results === 'function' ? results() : results;
        },
      },
    ],
  };
  return src;
}

test('findTorrents with a db: saves public results, answers from a fresh snapshot, never saves user results', async (t) => {
  quiet(t);
  const mock = mockFetch([[/cinemeta/, () => ({ meta: { name: 'Film', year: '2024' } })]]);
  t.after(() => mock.restore());
  const db = openDb(':memory:');
  t.after(() => db.close());
  const pub = fakeSource('pub', [{ infoHash: hash('a'), title: 'Film 2024 1080p', size: 1, seeders: 10, source: 'TPB' }]);
  const mine = fakeSource('mine', [{ infoHash: hash('b'), title: 'Film 2024 2160p', size: 1, seeders: 1, source: 'TorBox', scope: 'user' }], { perUser: true });
  const opts = { sources: [pub, mine], db, user: { provider: 'torbox', key: 'k' } };

  const first = await findTorrents('movie', 'tt9100002', opts);
  assert.equal(first.torrents.length, 2);
  assert.deepEqual(db.torrents.listForStremId('tt9100002').map((x) => x.infoHash), [hash('a')], 'only public results saved');

  const second = await findTorrents('movie', 'tt9100002', opts);
  assert.equal(pub.calls, 1, 'fresh snapshot: no second public scrape');
  assert.equal(mine.calls, 2, 'per-user source always runs live');
  assert.equal(second.torrents.length, 2);
});

test('findTorrents with a stale snapshot answers within the budget and refreshes in the background', async (t) => {
  quiet(t);
  const mock = mockFetch([[/cinemeta/, () => ({ meta: { name: 'Film', year: '2024' } })]]);
  t.after(() => mock.restore());
  const db = openDb(':memory:');
  t.after(() => db.close());
  db.torrents.saveForStremId('tt9100003', [{ infoHash: hash('a'), title: 'Film 2024 old', size: 1, seeders: 1, source: 'TPB' }]);
  db.scrapes.record('tt9100003', 1);
  const slow = fakeSource('slow', [{ infoHash: hash('c'), title: 'Film 2024 new', size: 1, seeders: 5, source: 'TPB' }], { delayMs: 150 });
  const started = Date.now();
  const res = await findTorrents('movie', 'tt9100003', { sources: [slow], db, freshMs: 0, budgetMs: 30 });
  assert.ok(Date.now() - started < 140, 'did not wait for the slow scrape');
  assert.deepEqual(res.torrents.map((x) => x.infoHash), [hash('a')]);
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(db.torrents.listForStremId('tt9100003').some((x) => x.infoHash === hash('c')), 'background scrape saved');
});

test('refresher re-scrapes stale popular ids with public sources only', async (t) => {
  quiet(t);
  const { refreshOnce } = await import('./refresher.js');
  const mock = mockFetch([[/cinemeta/, () => ({ meta: { name: 'Show', year: '2024' } })]]);
  t.after(() => mock.restore());
  const db = openDb(':memory:');
  t.after(() => db.close());
  db.scrapes.record('tt9100004:1:2', 0, Date.now() - 7 * 3600_000);
  const pub = fakeSource('pub', [{ infoHash: hash('e'), title: 'Show S01E02 1080p', size: 1, seeders: 2, source: 'TPB' }]);
  assert.equal(await refreshOnce(db, { sources: [pub] }), 1);
  assert.equal(db.torrents.listForStremId('tt9100004:1:2').length, 1);
  assert.equal(await refreshOnce(db, { sources: [pub] }), 0, 'now fresh');
});

test('an empty scrape is not cached as fresh, and an outage falls back to the last good list', async (t) => {
  quiet(t);
  const mock = mockFetch([[/cinemeta/, () => ({ meta: { name: 'Film', year: '2024' } })]]);
  t.after(() => mock.restore());
  const db = openDb(':memory:');
  t.after(() => db.close());
  let up = false;
  const src = fakeSource('flaky', () => (up ? [{ infoHash: hash('f'), title: 'Film 2024 1080p', size: 1, seeders: 3, source: 'TPB' }] : []));
  const first = await findTorrents('movie', 'tt9100005', { sources: [src], db });
  assert.equal(first.torrents.length, 0);
  up = true;
  const second = await findTorrents('movie', 'tt9100005', { sources: [src], db });
  assert.equal(second.torrents.length, 1, 'scraped again instead of serving the empty result');
  up = false;
  const third = await findTorrents('movie', 'tt9100005', { sources: [src], db, freshMs: 0 });
  assert.equal(third.torrents.length, 1, 'sources down: last good list is used');
});

test('pickFile finds episodes in packs named E05 / Ep 05 / Episode 5', () => {
  const pack = (names) => names.map((name, i) => ({ name, size: (i + 1) * 1e8 }));
  assert.equal(pickFile(pack(['Show/E04.mkv', 'Show/E05.mkv', 'Show/E06.mkv']), { season: 1, episode: 5, strict: true }).name, 'Show/E05.mkv');
  assert.equal(pickFile(pack(['Ep 01 - Pilot.mkv', 'Ep 02 - Next.mkv']), { season: 2, episode: 2, strict: true }).name, 'Ep 02 - Next.mkv');
  assert.equal(pickFile(pack(['Episode 9.mp4', 'Episode 10.mp4']), { season: 1, episode: 10, strict: true }).name, 'Episode 10.mp4');
  assert.equal(pickFile(pack(['Show.S02E05.mkv', 'Show.S02E06.mkv']), { season: 1, episode: 5, strict: true }), null, 'other season is still refused');
});
