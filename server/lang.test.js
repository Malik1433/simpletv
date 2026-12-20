import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectHindi, detectUrdu, parseSubtitleLanguages } from './lang.js';
import { sortStreams } from './pipeline/sort.js';
import { applyFilters } from './pipeline/filter.js';
import { enrich } from './pipeline/enrich.js';
import { normalizeConfig } from './config.js';
import { hash } from './test/fetch-mock.js';

const kind = (name, opts) => detectHindi(name, opts).kind;

test('detectHindi: original, dual, dub, line, subs, none', () => {
  assert.equal(kind('Pushpa.2.2024.1080p.WEB-DL.Hindi.ORG.DD5.1.x264', { originCountry: 'India' }), 'original');
  assert.equal(kind('Jawan 2023 1080p Hindi WEB-DL', { originCountry: 'India' }), 'original');
  assert.equal(detectHindi('Jawan 2023 1080p Hindi WEB-DL', { originCountry: 'India' }).confidence, 'medium');
  assert.equal(kind('Dune.2021.1080p.BluRay.Dual.Audio.Hindi.English'), 'dual');
  assert.equal(kind('Dune 2021 1080p [Hindi ORG + English]'), 'dual', 'ORG on a foreign film = one track of several');
  assert.equal(kind('Movie (2024) 1080p Hindi Dubbed WEB-DL'), 'dubbed');
  assert.equal(kind('Movie 2024 720p HQ Hindi Dub'), 'dubbed');
  assert.equal(kind('Movie 2024 720p Hindi Line Audio'), 'line');
  assert.equal(kind('Movie 2024 Hindi (Clean Audio) HDTS'), 'line');
  assert.equal(kind('Parasite.2019.1080p.Korean.Hindi.Subs'), 'subs');
  assert.equal(kind('Movie.2024.MULTi.1080p'), 'none', 'MULTi is not Hindi');
  assert.equal(kind('Within.2016.1080p'), 'none', '"hin" inside a word is not Hindi');
  assert.equal(kind('Movie 2024 1080p Hindi'), 'unknown');
  assert.equal(kind('Movie 2024 [Hi+En] 1080p'), 'dual');
  assert.equal(kind('फिल्म 2024 हिंदी 1080p', { originCountry: 'India' }), 'original');
});

test('detectUrdu and subtitle languages', () => {
  assert.equal(detectUrdu('Humsafar.S01E01.Urdu.720p', { originCountry: 'Pakistan' }).kind, 'original');
  assert.equal(detectUrdu('Ertugrul S01E01 Urdu Dubbed 720p').kind, 'dubbed');
  assert.equal(detectUrdu('Movie 2024 Urdu Subs').kind, 'subs');
  assert.deepEqual(parseSubtitleLanguages('Movie 2024 ESub Sub Hindi').sort(), ['english', 'hindi']);
});

const mk = (id, title, extra = {}) => ({ infoHash: hash(id), title, size: 1e9, seeders: 10, source: 'TPB', ...extra });

test('ranking: original Hindi > dual > dub > line inside the same resolution', () => {
  const cfg = normalizeConfig({ preferredLang: ['hindi'] });
  const list = enrich([
    mk('a', 'Film 2024 1080p Hindi Line Audio'),
    mk('b', 'Film 2024 1080p Hindi Dubbed'),
    mk('c', 'Film 2024 1080p Dual Audio Hindi English'),
    mk('d', 'Film 2024 1080p Hindi ORG DD5.1'),
    mk('e', 'Film 2024 1080p English'),
  ], { originCountry: 'India' });
  assert.deepEqual(sortStreams(list, cfg).map((t) => t.infoHash[0]), ['d', 'c', 'b', 'a', 'e']);
});

test('langFirst puts any Hindi above higher-resolution English; hideLineAudio drops line audio', () => {
  const streams = enrich([mk('a', 'Film 2024 2160p English'), mk('b', 'Film 2024 720p Hindi Dubbed'), mk('c', 'Film 2024 1080p Hindi Line Audio')]);
  const normal = normalizeConfig({ preferredLang: ['hindi'] });
  assert.equal(sortStreams(streams, normal)[0].infoHash[0], 'a');
  const first = normalizeConfig({ preferredLang: ['hindi'], langFirst: true, hideLineAudio: true });
  assert.deepEqual(sortStreams(applyFilters(streams, first), first).map((t) => t.infoHash[0]), ['b', 'a']);
});
