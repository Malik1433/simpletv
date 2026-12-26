// Characterization tests for findTorrents: which sources are asked, how results
// are merged and which releases are thrown away. Every IMDb id is unique per test
// because scraper responses are cached in memory by URL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findTorrents } from './scrapers.js';
import { mockFetch, quiet, hash } from './test/fetch-mock.js';

const tpb = (h, name, seeders) => ({ info_hash: h.toUpperCase(), name, size: '1000', seeders: String(seeders) });

test('movie: merges sources, keeps the best-seeded copy of a hash and drops junk', async (t) => {
  quiet(t);
  const mock = mockFetch([
    [/v3-cinemeta\.strem\.io\/meta\/movie\/tt9000001\.json/, () => ({ meta: { name: 'Pushpa: The Rule - Part 2', year: '2024' } })],
    [
      /torrentio\.strem\.fun\/stream\/movie\/tt9000001\.json/,
      () => ({
        streams: [
          {
            infoHash: hash('a'),
            title: 'Pushpa 2 2024\n👤 50 💾 2.5 GB ⚙️ ThePirateBay',
            behaviorHints: { filename: 'Pushpa.2.2024.1080p.WEB-DL.mkv' },
          },
        ],
      }),
    ],
    [
      /apibay\.org\/q\.php/,
      (url) =>
        url.includes('tt9000001')
          ? []
          : [
              tpb(hash('a'), 'Pushpa 2 The Rule 2024 1080p', 500),
              tpb(hash('b'), 'Pushpa 2 The Rule 2024 2160p', 40),
              tpb(hash('c'), 'Some Other Film 2024 1080p', 900),
              tpb(hash('d'), 'Pushpa 2 2024 1080p setup.exe', 900),
              tpb('0'.repeat(40), 'Pushpa 2 2024 no hash', 900),
            ],
    ],
  ]);
  t.after(() => mock.restore());

  const { meta, torrents } = await findTorrents('movie', 'tt9000001');
  assert.equal(meta.name, 'Pushpa: The Rule - Part 2');
  const byHash = Object.fromEntries(torrents.map((x) => [x.infoHash, x]));
  assert.deepEqual(Object.keys(byHash).sort(), [hash('a'), hash('b')]);
  assert.equal(byHash[hash('a')].seeders, 500, 'the copy with more seeders wins');
  assert.equal(byHash[hash('a')].source, 'TPB');
  assert.equal(byHash[hash('b')].infoHash, hash('b'), 'hashes are lower-cased');

  // Title variants: the full title and the short "Pushpa 2" form are both searched.
  const tpbQueries = mock.urls(/apibay/).map((u) => decodeURIComponent(new URL(u).searchParams.get('q')));
  assert.ok(tpbQueries.includes('Pushpa The Rule Part 2 2024'));
  assert.ok(tpbQueries.includes('Pushpa 2 2024'));
  for (const host of ['torrentio', 'zileanfortheweebs', 'list_movies', 'api.knaben.org', 'solidtorrents', 'torrents-csv']) {
    assert.ok(mock.urls().some((u) => u.includes(host)), `${host} is queried for movies`);
  }
});

test('movie: Torrentio size and seeders are read from its title line', async (t) => {
  quiet(t);
  const mock = mockFetch([
    [/cinemeta/, () => ({ meta: null })],
    [
      /torrentio.*tt9000003/,
      () => ({ streams: [{ infoHash: hash('e'), title: 'Film\n👤 12 💾 700 MB ⚙️ X', behaviorHints: { filename: 'Film.2021.720p.mkv' } }] }),
    ],
  ]);
  t.after(() => mock.restore());
  const { torrents } = await findTorrents('movie', 'tt9000003');
  assert.deepEqual(torrents, [{ infoHash: hash('e'), title: 'Film.2021.720p.mkv', size: 700 * 1024 ** 2, seeders: 12, source: 'Torrentio' }]);
});

test('series: keeps the right episode and season packs, validates IMDb-keyed sources', async (t) => {
  quiet(t);
  const mock = mockFetch([
    [/v3-cinemeta\.strem\.io\/meta\/series\/tt9000002\.json/, () => ({ meta: { name: 'Some Show' } })],
    [
      /eztvx\.to\/api\/get-torrents\?imdb_id=9000002/,
      () => ({
        torrents: [
          { hash: hash('1'), filename: 'Some.Show.S01E02.1080p.mkv', season: '1', episode: '2', size_bytes: '10', seeds: 5 },
          { hash: hash('2'), filename: 'Some.Show.S01E03.1080p.mkv', season: '1', episode: '3', size_bytes: '10', seeds: 5 },
        ],
      }),
    ],
    [
      /apibay\.org\/q\.php/,
      () => [
        tpb(hash('3'), 'Some Show S01E02 720p', 3),
        tpb(hash('4'), 'Some Show S01E05 720p', 3),
        tpb(hash('5'), 'Some Show S01 Complete 1080p', 3),
      ],
    ],
    [/zileanfortheweebs.*ImdbId=tt9000002/, () => [{ info_hash: hash('6'), raw_title: 'whatever', size: 1 }, { info_hash: hash('7'), trash: true }]],
  ]);
  t.after(() => mock.restore());

  const { torrents } = await findTorrents('series', 'tt9000002:1:2');
  assert.deepEqual(torrents.map((x) => x.infoHash).sort(), [hash('1'), hash('3'), hash('5')]);
  const zileanUrl = mock.urls(/zilean/)[0];
  assert.match(zileanUrl, /ImdbId=tt9000002&Season=1&Episode=2/);
  const tpbQueries = mock.urls(/apibay/).map((u) => decodeURIComponent(new URL(u).searchParams.get('q')));
  assert.deepEqual(tpbQueries.sort(), ['Some Show German', 'Some Show Hindi', 'Some Show S01', 'Some Show S01E02']);
});

test('a failing source is skipped and the rest still answer', async (t) => {
  quiet(t);
  const mock = mockFetch([
    [/cinemeta/, () => ({ meta: { name: 'Lonely', year: 2001 } })],
    [/torrentio/, () => { throw new Error('network down'); }],
    [/zilean/, () => [{ info_hash: hash('8'), raw_title: 'Lonely 2001 1080p' }]],
  ]);
  t.after(() => mock.restore());
  const { torrents } = await findTorrents('movie', 'tt9000004');
  assert.deepEqual(torrents.map((x) => x.source), ['Zilean']);
});

test('series: Torrentio preserves pack releaseTitle and filters >5 subtitle flags without explicit audio marker', async (t) => {
  quiet(t);
  const mock = mockFetch([
    [/v3-cinemeta\.strem\.io\/meta\/series\/tt9000005\.json/, () => ({ meta: { name: 'Solo Leveling' } })],
    [
      /torrentio\.strem\.fun\/stream\/series\/tt9000005%3A1%3A1\.json/,
      () => ({
        streams: [
          {
            infoHash: hash('1'),
            title: "Solo Leveling S01 Complete 1080p GERMAN\nS01E01-I'm Used to It.mkv\n👤 50 💾 1.5 GB ⚙️ Nyaa\n🇬🇧 / 🇩🇪",
            behaviorHints: { filename: "S01E01-I'm Used to It.mkv" },
          },
          {
            infoHash: hash('2'),
            title: 'Solo Leveling S01E01 1080p WEB-DL\n👤 20 💾 800 MB ⚙️ Nyaa\n🇬🇧 / 🇯🇵 / 🇩🇪 / 🇫🇷 / 🇪🇸 / 🇮🇹 / 🇳🇱',
            behaviorHints: { filename: 'Solo.Leveling.S01E01.1080p.WEB-DL.mkv' },
          },
        ],
      }),
    ],
  ]);
  t.after(() => mock.restore());

  const { torrents } = await findTorrents('series', 'tt9000005:1:1');
  const byHash = Object.fromEntries(torrents.map((x) => [x.infoHash, x]));
  assert.ok(byHash[hash('1')], 'pack entry matched via releaseTitle');
  assert.equal(byHash[hash('1')].releaseTitle, 'Solo Leveling S01 Complete 1080p GERMAN');
  assert.deepEqual(byHash[hash('1')].audioLabels, ['German', 'English']);
  assert.equal(byHash[hash('2')].audioLabels, undefined, 'subtitle-only flag spam dropped');
});

