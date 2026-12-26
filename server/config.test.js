// Characterization tests for the URL config (Debridio-compatible base64 JSON).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeConfig, decodeConfig, normalizeConfig, isUsable, RESOLUTIONS, DEFAULT_EXCLUDED, PROVIDERS } from './config.js';

test('normalizeConfig fills Debridio defaults for an empty object', () => {
  assert.deepEqual(normalizeConfig({}), {
    provider: '',
    providerKey: '',
    disableUncached: false,
    includeAioInstant: false,
    verifyTracks: false,
    maxSize: 0,
    maxReturnPerQuality: 0,
    resolutions: [...RESOLUTIONS],
    excludedQualities: [...DEFAULT_EXCLUDED],
    preferredLang: [],
    langFirst: false,
    hideLineAudio: false,
    preset: '',
    includeKeywords: [],
    excludeKeywords: [],
    requireRegex: '',
    excludeRegex: '',
    minSeeders: 0,
    minSize: 0,
    maxSizeEpisode: 0,
    maxTotalResults: 0,
    excludeEncodes: [],
    excludeTags: [],
    excludeAudio: [],
    exclude3D: false,
    excludePacks: false,
    excludeUnknownSize: false,
    dedupeMode: 'smart',
    proxyType: '',
    proxyUrl: '',
    proxyPassword: '',
    useStremThruCache: false,
    enableCatalog: false,
    enableDiscoveryCatalogs: false,
    tmdbCatalogs: [],
    sortOrder: [],
    nameTemplate: '',
    titleTemplate: '',
    addons: [],
    userNewznab: [],
    extraProviders: [],
  });
});

test('normalizeConfig lower-cases provider and rejects unknown ones', () => {
  assert.equal(normalizeConfig({ provider: 'TorBox' }).provider, 'torbox');
  assert.equal(normalizeConfig({ provider: 'nope' }).provider, '');
  assert.deepEqual(Object.keys(PROVIDERS), ['realdebrid', 'alldebrid', 'premiumize', 'torbox', 'debridlink', 'easydebrid', 'offcloud', 'p2p']);
});

test('normalizeConfig parses Debridio string numbers and drops junk', () => {
  const cfg = normalizeConfig({
    provider: 'torbox',
    providerKey: '  key  ',
    maxSize: '15.5',
    maxReturnPerQuality: '3',
    resolutions: ['4k', 'bogus', '1080p'],
    excludedQualities: ['CAM', 'nope'],
    preferredLang: ['hindi', 7],
    disableUncached: 1,
  });
  assert.equal(cfg.providerKey, 'key');
  assert.equal(cfg.maxSize, 15.5);
  assert.equal(cfg.maxReturnPerQuality, 3);
  assert.deepEqual(cfg.resolutions, ['4k', '1080p']);
  assert.deepEqual(cfg.excludedQualities, ['CAM']);
  assert.deepEqual(cfg.preferredLang, ['hindi', '7']);
  assert.equal(cfg.disableUncached, true);
});

test('Debridio empty strings for maxSize / maxReturnPerQuality mean "no limit"', () => {
  const cfg = normalizeConfig({ maxSize: '', maxReturnPerQuality: '', resolutions: [], excludedQualities: [] });
  assert.equal(cfg.maxSize, 0);
  assert.equal(cfg.maxReturnPerQuality, 0);
  assert.deepEqual(cfg.resolutions, []);
  assert.deepEqual(cfg.excludedQualities, []);
});

test('decodeConfig accepts base64url, standard base64 with padding, and rejects garbage', () => {
  const raw = { provider: 'torbox', providerKey: 'k+/=?', resolutions: ['4k'] };
  const url = encodeConfig(raw);
  assert.ok(!/[+/=]/.test(url), 'encodeConfig output must be URL safe');
  assert.equal(decodeConfig(url).providerKey, 'k+/=?');
  const std = Buffer.from(JSON.stringify(raw)).toString('base64');
  assert.equal(decodeConfig(std).providerKey, 'k+/=?');
  assert.equal(decodeConfig(''), null);
  assert.equal(decodeConfig(undefined), null);
  assert.equal(decodeConfig('not-base64-json!!'), null);
});

test('isUsable needs both provider and key', () => {
  assert.equal(isUsable(null), false);
  assert.equal(isUsable(normalizeConfig({ provider: 'torbox' })), false);
  assert.equal(isUsable(normalizeConfig({ providerKey: 'k' })), false);
  assert.equal(isUsable(normalizeConfig({ provider: 'torbox', providerKey: 'k' })), true);
});
