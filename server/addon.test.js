import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseResolution, parseQuality, parseLanguages, parseTags, matchesEpisode, pickFile, cleanDisplayTitle, formatSize } from './parse.js';
import { encodeConfig, decodeConfig } from './config.js';
import { filterAndSort } from './addon.js';

test('parseResolution', () => {
  assert.equal(parseResolution('Movie.2020.2160p.WEB-DL'), '4k');
  assert.equal(parseResolution('Movie 1080p BluRay'), '1080p');
  assert.equal(parseResolution('Movie.720p.HDTV'), '720p');
  assert.equal(parseResolution('Movie DVDRip'), 'unknown');
});

test('parseQuality', () => {
  assert.equal(parseQuality('Movie.2020.2160p.BluRay.REMUX.HEVC'), 'BluRay REMUX');
  assert.equal(parseQuality('Movie.2020.1080p.WEB-DL.x264'), 'WEB-DL');
  assert.equal(parseQuality('Movie.2020.1080p.WEBRip.x264'), 'WEBRip');
  assert.equal(parseQuality('Movie.2023.HDCAM.x264'), 'CAM');
  assert.equal(parseQuality('Movie.2023.1080p.HDTS'), 'TeleSync');
});

test('parseLanguages', () => {
  assert.deepEqual(parseLanguages('Movie.2020.1080p.ITA.ENG'), ['english', 'italian']);
  assert.ok(parseLanguages('Movie 2020 Hindi Dual Audio 1080p').includes('hindi'));
  assert.ok(parseLanguages('Star.Trek.2016.2160p[En+Hi+].mkv').includes('hindi'));
  assert.ok(parseLanguages('Star.Trek.2016.2160p[En+Hi+].mkv').includes('english'));
});

test('parseTags, cleanDisplayTitle, and formatSize', () => {
  assert.ok(parseTags('Movie.2026.2160p.DV.HDR10+.HEVC').includes('HDR10+'));
  assert.equal(cleanDisplayTitle('www.1TamilMV.durban - Show S01E07.mkv'), 'Show S01E07.mkv');
  assert.equal(formatSize(807.51 * 1024 ** 2), '807.51 MB');
});

test('matchesEpisode', () => {
  assert.ok(matchesEpisode('Show.S01E02.1080p', 1, 2));
  assert.ok(!matchesEpisode('Show.S01E03.1080p', 1, 2));
  assert.ok(matchesEpisode('Show S01 1080p Complete', 1, 2));
  assert.ok(!matchesEpisode('Show S01 1080p', 1, 2, { allowPack: false }));
  assert.ok(matchesEpisode('Show.S02E01E02.720p', 2, 2));
  assert.ok(matchesEpisode('Constable Kanakam S01 - Ep1.mkv', 1, 1, { allowPack: false }));
  assert.ok(!matchesEpisode('Constable Kanakam S01 - Ep2.mkv', 1, 1, { allowPack: false }));
  assert.ok(matchesEpisode('Show S01 EP (01-06) 1080p', 1, 3));
});

test('pickFile prefers matching episode, then largest video', () => {
  const files = [
    { name: 'Show.S01E01.mkv', path: 'Show.S01E01.mkv', size: 900 },
    { name: 'Show.S01E02.mkv', path: 'Show.S01E02.mkv', size: 800 },
    { name: 'sample.mkv', path: 'sample.mkv', size: 5000 },
  ];
  assert.equal(pickFile(files, { season: 1, episode: 2 }).name, 'Show.S01E02.mkv');
  assert.equal(pickFile(files).name, 'Show.S01E01.mkv');
  assert.equal(pickFile([{ name: 'Movie.2026.1080p.exe', path: 'Movie.2026.1080p.exe', size: 1000000 }]), null);
});

test('config round-trips and accepts btoa() output', () => {
  const cfg = { provider: 'torbox', providerKey: 'k', resolutions: ['1080p', '4k'], preferredLang: ['hindi'] };
  const back = decodeConfig(encodeConfig(cfg));
  assert.equal(back.provider, 'torbox');
  assert.deepEqual(back.resolutions, ['1080p', '4k']);
  const b64 = Buffer.from(JSON.stringify(cfg)).toString('base64');
  assert.equal(decodeConfig(b64).providerKey, 'k');
});

test('filterAndSort applies resolution order, caps and exclusions', () => {
  const cfg = decodeConfig(
    encodeConfig({
      provider: 'torbox', providerKey: 'k', resolutions: ['1080p', '4k'], maxReturnPerQuality: 1,
      excludedQualities: ['CAM'], maxSize: 10, disableUncached: true,
    }),
  );
  const t = (h, title, size, seeders = 10) => ({ infoHash: h.repeat(40), title, size, seeders, source: 'x' });
  const list = [
    t('a', 'Movie 2160p WEB-DL', 5 * 1024 ** 3),
    t('b', 'Movie 1080p WEB-DL', 2 * 1024 ** 3),
    t('c', 'Movie 1080p BluRay', 3 * 1024 ** 3),
    t('d', 'Movie 1080p HDCAM', 1 * 1024 ** 3),
    t('e', 'Movie 720p WEB-DL', 1 * 1024 ** 3),
    t('f', 'Movie 2160p REMUX', 60 * 1024 ** 3),
  ];
  const cached = new Map([['b'.repeat(40), false]]);
  const out = filterAndSort(list, cfg, cached);
  assert.deepEqual(out.map((x) => x.infoHash[0]), ['c', 'a']);
});

test('filterAndSort drops non-video cached torrents and picks exact pack episode', () => {
  const cfg = decodeConfig(encodeConfig({ provider: 'torbox', providerKey: 'k', disableUncached: true }));
  const badHash = '1'.repeat(40);
  const packHash = '2'.repeat(40);
  const list = [
    { infoHash: badHash, title: 'Fake Movie 2026 1080p WEB', size: 1000, seeders: 10, source: 'TPB' },
    { infoHash: packHash, title: 'Show (2025) 4k Telugu S01 EP (01-06) WEB-DL', size: 10000, seeders: 5, source: 'SolidTorrents' },
  ];
  const cached = new Map([
    [badHash, true],
    [packHash, true],
  ]);
  const filesMap = new Map([
    [badHash, [{ id: 0, name: 'Fake.Movie.2026.exe', path: 'Fake.Movie.2026.exe', size: 1000 }]],
    [
      packHash,
      [
        { id: 0, name: 'Show S01 - Ep1.mkv', path: 'Show S01 - Ep1.mkv', size: 1500 },
        { id: 1, name: 'Show S01 - Ep2.mkv', path: 'Show S01 - Ep2.mkv', size: 3000 },
      ],
    ],
  ]);
  const out = filterAndSort(list, cfg, cached, { season: 1, episode: 1, filesMap });
  assert.equal(out.length, 1);
  assert.equal(out[0].displayTitle, 'Show S01 - Ep1.mkv');
  assert.equal(out[0].size, 1500);
  assert.equal(out[0].isPack, true);
});
