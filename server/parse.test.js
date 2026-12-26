// Characterization tests for release-name parsing. They pin today's behaviour,
// including known gaps (marked "known gap") that later phases are meant to fix.
// When a later phase fixes one on purpose, update the assertion in the same PR.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseResolution, parseQuality, parseLanguages, parseAudioLabel, parseTags,
  matchesEpisode, isSeasonPackTitle, isVideo, cleanDisplayTitle, formatSize,
} from './parse.js';

test('parseResolution covers every bucket', () => {
  const cases = {
    'Movie 4320p': '8k',
    'Movie UHD': '4k',
    'Movie 1440p': '1440p',
    'Movie 1080i': '1080p',
    'Movie 480p': '480p',
    'Movie SD': '480p',
    'Movie 360p': '360p',
    'Movie.2020.x264': 'unknown',
  };
  for (const [name, want] of Object.entries(cases)) assert.equal(parseResolution(name), want, name);
});

test('parseQuality maps release sources', () => {
  const cases = {
    'Movie.2020.1080p.WEB': 'WEB-DL',
    'Movie.2020.AMZN.WEB.1080p': 'WEB-DL',
    'Movie.2020.WEB-Rip': 'WEBRip',
    'Movie.2020.HDRip': 'HDRip',
    'Movie.2020.BRRip': 'BRRip',
    'Movie.2020.BDRip': 'BDRip',
    'Movie.2020.DVDScr': 'SCR',
    'Movie.2020.TC': 'TeleCine',
    'Movie.2020.HDTV': 'HDTV',
    'Movie.2020.DVD9': 'DVD',
    'Movie.2020.UHD.BluRay.2160p': 'BluRay',
  };
  for (const [name, want] of Object.entries(cases)) assert.equal(parseQuality(name), want, name);
  assert.equal(parseQuality('Movie.2020.x264'), null);
  assert.equal(parseQuality('Movie.2020.PreDVD'), null, 'known gap: PreDVD is not detected as a cam source');
});

test('parseLanguages: words, short codes and bracket tags', () => {
  assert.deepEqual(parseLanguages('Movie (Hi+Te) 1080p'), ['hindi', 'telugu']);
  assert.deepEqual(parseLanguages('Movie.2020.TRUEFRENCH.1080p'), ['french']);
  assert.deepEqual(parseLanguages('Chernobyl.2019.1080p.PL'), ['polish']);
  assert.deepEqual(parseLanguages('Movie.2020.1080p'), []);
  assert.deepEqual(parseLanguages('Movie 2020 Dual-Audio Hindi English'), ['english', 'hindi']);
});

test('parseLanguages: MULTi is not Hindi, Eng is English, subtitles are not audio', () => {
  assert.deepEqual(parseLanguages('Movie.2020.MULTi.1080p'), []);
  assert.deepEqual(parseLanguages('Movie 2020 Hin Eng 720p'), ['english', 'hindi']);
  assert.deepEqual(parseLanguages('Movie 2020 1080p Korean Hindi Subs'), ['korean']);
  assert.deepEqual(parseLanguages('Movie 2020 1080p ESub'), []);
  assert.deepEqual(parseLanguages('Drama.S01E01.Urdu.720p'), ['urdu']);
  assert.deepEqual(parseLanguages('Movie (Ta+Ml+Kn) 1080p'), ['tamil', 'malayalam', 'kannada']);
});

test('parseAudioLabel', () => {
  assert.equal(parseAudioLabel('Movie.2020.MULTi.1080p'), 'Multi Audio');
  assert.equal(parseAudioLabel('Movie.2020.Multi.Audio.1080p'), 'Multi Audio');
  assert.equal(parseAudioLabel('Movie 2020 Dual-Audio Hindi'), 'Dual Audio');
  assert.equal(parseAudioLabel('Movie.2020.1080p'), null);
});

test('parseTags: HDR family, Dolby Vision, codec and Atmos', () => {
  assert.deepEqual(parseTags('M.DoVi.HDR.x265.Atmos'), ['HDR', 'DV', 'HEVC', 'Atmos']);
  assert.deepEqual(parseTags('M.HDR10.h264'), ['HDR', 'AVC']);
  assert.deepEqual(parseTags('M.Dolby.Vision.HEVC'), ['DV', 'HEVC']);
  assert.deepEqual(parseTags('M.HDR10Plus.AVC'), ['HDR10+', 'AVC']);
});

test('matchesEpisode: alternate notations and packs', () => {
  assert.equal(matchesEpisode('Show 1x02', 1, 2), true);
  assert.equal(matchesEpisode('Show S1E2', 1, 2), true);
  assert.equal(matchesEpisode('Show.S01E01-E03', 1, 2), true);
  assert.equal(matchesEpisode('Show Season 2 Complete', 2, 5), true);
  assert.equal(matchesEpisode('Show Complete Series', 4, 1), true);
  assert.equal(matchesEpisode('Show 2020', 1, 1), false);
  assert.equal(matchesEpisode('Show S01-S03', 2, 1), true, 'multi-season range includes season 2');
});

test('isVideo ignores samples and non-video files', () => {
  assert.equal(isVideo('a.mkv'), true);
  assert.equal(isVideo('a.MP4'), true);
  assert.equal(isVideo('a.sample.mkv'), false);
  assert.equal(isVideo('Sample.mkv'), false);
  assert.equal(isVideo('a.srt'), false);
});

test('cleanDisplayTitle and formatSize edge cases', () => {
  assert.equal(cleanDisplayTitle(null), '');
  assert.equal(cleanDisplayTitle('  www.Site.org - Movie.mkv'), 'www.Site.org - Movie.mkv', 'known gap: leading spaces block the site-prefix strip');
  assert.equal(formatSize(0), '?');
  assert.equal(formatSize(1024 ** 3), '1.00 GB');
  assert.equal(formatSize(1.5 * 1024 ** 3), '1.50 GB');
});

test('matchesEpisode handles anime revision, spaced S1 - 01, and season-1 fallbacks', () => {
  assert.equal(matchesEpisode('Solo Leveling (2024) - S01E01v2 - Im Used to It.mkv', 1, 1), true);
  assert.equal(matchesEpisode('[Salieri] Attack On Titan S1 - 01 (1080p) (HDR).mkv', 1, 1), true);
  assert.equal(matchesEpisode('[Salieri] Attack On Titan S1 - 01 (1080p) (HDR).mkv', 1, 2), false);
  assert.equal(matchesEpisode('Solo Leveling - 01 (2160p H265).mkv', 1, 1), true);
  assert.equal(matchesEpisode('Solo Leveling - 01 (2160p H265).mkv', 2, 1), false);
  assert.equal(matchesEpisode('Attack on Titan Episode 01.mkv', 1, 1), true);
  assert.equal(matchesEpisode('Attack on Titan Episode 01.mkv', 1, 1, { allowPack: false }), false);
  assert.equal(matchesEpisode('Solo Leveling E01 S03(1080p English Sub).mp4', 1, 1), false);
});

test('isSeasonPackTitle detects packs and excludes single episodes', () => {
  assert.equal(isSeasonPackTitle('Dark.S01.Complete.1080p.WEB-DL'), true);
  assert.equal(isSeasonPackTitle('Tantara.S01E01E08.720p.Rus'), true);
  assert.equal(isSeasonPackTitle('Money Heist S01-S03 2160p'), true);
  assert.equal(isSeasonPackTitle('Dark.S01E01-E04.1080p'), true);
  assert.equal(isSeasonPackTitle('Mirzapur S01 Complete E01-09 Hindi WebRip'), true);
  assert.equal(isSeasonPackTitle('[Salieri] Attack on Titan S1 BD (1080p) [Batch]'), true);
  assert.equal(isSeasonPackTitle('Show Complete Series 1080p'), true);
  assert.equal(isSeasonPackTitle('Dark.S01E01.1080p.WEB-DL.mkv'), false);
  assert.equal(isSeasonPackTitle('Solo Leveling - 01 (2160p)'), false);
  assert.equal(isSeasonPackTitle('Attack on Titan Episode 01.mkv'), false);
  assert.equal(isSeasonPackTitle('[Salieri] Attack On Titan S1 - 01 (1080p).mkv'), false);
});

