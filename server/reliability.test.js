import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickFile, parseLanguages, parseQuality } from './parse.js';
import { getProvider } from './debrid.js';
import { mockFetch, hash } from './test/fetch-mock.js';
import { redact } from './log.js';
import { accountTag } from './account-tag.js';
import { parseSubtitleLanguages } from './lang.js';

const target = { season: 2, episode: 5, strict: true };
test('strict single files reject wrong episode-only labels', () => {
  for (const name of ['E04.mkv', 'Ep 04.mp4', 'Episode 4.mkv', 'Season 1/E05.mkv']) {
    assert.equal(pickFile([{ name }], target), null, name);
  }
  assert.equal(pickFile([{ name: 'E05.mp4' }], target).name, 'E05.mp4');
});
test('season directories disambiguate duplicated episode numbers', () => {
  const valid = { name: 'E05.mkv', path: 'Show/Season 02/E05.mkv', size: 10 };
  const wrong = { name: 'E05.mkv', path: 'Show/S01/E05.mkv', size: 100 };
  assert.equal(pickFile([wrong, valid], target), valid);
});
test('German subtitle-only indicators are not audio tracks', () => {
  for (const label of ['German Subs', 'Subtitles German', 'DEU.Subs', 'Deutsch Subs']) {
    const title = 'Example English 1080p ' + label;
    assert.deepEqual(parseLanguages(title), ['english']);
    assert.ok(parseSubtitleLanguages(title).includes('german'));
  }
  assert.deepEqual(parseLanguages('Film German Dual Audio'), ['german']);
  assert.deepEqual(parseLanguages('Film Dual Audio'), []);
});
test('TS container extension alone does not mean TeleSync', () => {
  assert.equal(parseQuality('Example.1080p.WEB-DL.ts'), 'WEB-DL');
  assert.equal(parseQuality('Example.TS.1080p.mkv'), 'TeleSync');
});
test('account identity distinguishes providers and similar keys', async (t) => {
  const a = 'sample-A-0000', b = 'sample-B-0000';
  assert.notEqual(accountTag('torbox', a), accountTag('premiumize', a));
  const h = hash('c');
  const mock = mockFetch([[/checkcached/, () => ({ data: mock.calls.length === 1 ? [{ hash: h }] : [] })]]);
  t.after(() => mock.restore());
  for (const key of [a, b, a]) {
    assert.equal((await getProvider('torbox', key).checkCached([h])).get(h), key === a);
  }
  assert.equal(mock.calls.length, 2);
});
test('logs remove the entire encrypted install suffix even for ids ending in dash', () => {
  const token = 'c_' + 'a'.repeat(21) + '-.one.two.three';
  assert.equal(redact('/' + token + '/manifest.json'), '/c_aaaa…/manifest.json');
});
