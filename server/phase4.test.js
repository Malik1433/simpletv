// Phase 4: advanced filters, stackable sort, templates, extra addons (SSRF-guarded).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPrivateIp, assertPublicUrl, _setLookup } from './ssrf.js';
import { compileSafeRegex } from './safe-regex.js';
import { applyFilters } from './pipeline/filter.js';
import { sortStreams } from './pipeline/sort.js';
import { renderTemplate, templateValues } from './pipeline/template.js';
import { formatStream } from './pipeline/format.js';
import { enrich } from './pipeline/enrich.js';
import { normalizeConfig, addonBase } from './config.js';
import { createStoredConfig, ConfigError } from './config-store.js';
import addons, { parseAddonStreams } from './sources/addons.js';
import { mockFetch, quiet, hash } from './test/fetch-mock.js';

const GB = 1024 ** 3;
const mk = (id, title, extra = {}) => ({ infoHash: hash(id), title, size: 2 * GB, seeders: 10, source: 'TPB', ...extra });
const ids = (list) => list.map((t) => t.infoHash[0]).join('');

test('isPrivateIp covers loopback, LAN, link-local, CGNAT, metadata and IPv6 forms', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', 'not-an-ip']) {
    assert.equal(isPrivateIp(ip), true, ip);
  }
  for (const ip of ['1.1.1.1', '8.8.8.8', '172.32.0.1', '2606:4700::1111']) assert.equal(isPrivateIp(ip), false, ip);
});

test('assertPublicUrl: scheme, port, credentials, local names and DNS answers', async () => {
  const pub = async () => [{ address: '93.184.216.34' }];
  const priv = async () => [{ address: '93.184.216.34' }, { address: '10.0.0.5' }];
  await assertPublicUrl('https://addon.example.com/x', { lookup: pub });
  const bad = [
    ['http://addon.example.com', pub],
    ['https://addon.example.com:8443', pub],
    ['https://u:p@addon.example.com', pub],
    ['https://localhost/x', pub],
    ['https://127.0.0.1/x', pub],
    ['https://[::1]/x', pub],
    ['https://rebind.example.com', priv],
    ['file:///etc/passwd', pub],
    ['nonsense', pub],
  ];
  for (const [url, lookup] of bad) await assert.rejects(assertPublicUrl(url, { lookup }), { code: 'UNSAFE_URL' }, url);
});

test('compileSafeRegex accepts normal patterns and refuses dangerous ones', () => {
  assert.ok(compileSafeRegex('\\b(hindi|urdu)\\b').test('Movie HINDI 1080p'));
  assert.ok(compileSafeRegex('(hindi|urdu)?').test('Movie 1080p'));
  assert.equal(compileSafeRegex(''), null);
  for (const p of ['(a+)+$', '(x|y*)*', '(\\w+\\s?)+', '(a|aa)+', '(foo|bar)*', '((a|aa))+', '(a)\\1', '(?<=x)y', 'a'.repeat(121), '(unclosed']) {
    assert.throws(() => compileSafeRegex(p), undefined, p);
  }
});

test('filters: keywords, regex, min seeders/size, codecs and HDR tags', () => {
  const list = enrich([
    mk('a', 'Film 2024 1080p WEB-DL x264 Hindi'),
    mk('b', 'Film 2024 1080p WEB-DL x265 YIFY', { seeders: 1 }),
    mk('c', 'Film 2024 2160p DV HEVC Hindi', { size: 10 * GB }),
    mk('d', 'Film 2024 1080p HDTV AV1 Hindi', { size: 0.3 * GB }),
  ]);
  const f = (extra) => ids(applyFilters(list, normalizeConfig(extra)));
  assert.equal(f({ includeKeywords: 'hindi' }), 'acd');
  assert.equal(f({ excludeKeywords: ['yify', 'hdtv'] }), 'ac');
  assert.equal(f({ requireRegex: 'x26[45]' }), 'ab');
  assert.equal(f({ excludeRegex: '\\bDV\\b' }), 'abd');
  assert.equal(f({ minSeeders: 5 }), 'acd');
  assert.equal(f({ minSize: 1 }), 'abc');
  assert.equal(f({ excludeEncodes: ['AV1', 'HEVC'] }), 'a');
  assert.equal(f({ excludeTags: ['DV'] }), 'abd');
});

test('stackable sort: user order first, classic order as tie-breaker', () => {
  const list = enrich([
    mk('a', 'Film 2024 2160p WEB-DL', { size: 9 * GB, seeders: 5 }),
    mk('b', 'Film 2024 1080p BluRay REMUX', { size: 20 * GB, seeders: 50 }),
    mk('c', 'Film 2024 1080p WEB-DL', { size: 3 * GB, seeders: 500 }),
  ]);
  assert.equal(ids(sortStreams(list, normalizeConfig({}))), 'acb', 'classic: resolution, then seeders');
  assert.equal(ids(sortStreams(list, normalizeConfig({ sortOrder: ['seeders'] }))), 'cba');
  assert.equal(ids(sortStreams(list, normalizeConfig({ sortOrder: ['quality', 'size'] }))), 'bac');
  assert.equal(ids(sortStreams(list, normalizeConfig({ sortOrder: ['size'] }))), 'bac');
});

test('templates: fields, optional [segments] and new lines', () => {
  const [t] = enrich([mk('a', 'Film.2024.2160p.WEB-DL.DV.HEVC.DDP5.1.Hindi.English-GRP.mkv', { seeders: 42 })]);
  t.cached = true;
  const v = templateValues(t, { providerShort: 'TB' });
  assert.equal(renderTemplate('{provider}{cached} {res}', v), 'TB⚡ 4K');
  assert.equal(renderTemplate('[👤 {seeders}][💾 {size}]\\n{codec} {audio} {channels} [{hdr}] {group}', v), '💾 2.00 GB\nHEVC DD+ 5.1 DV GRP');
  assert.equal(renderTemplate('{langs}[ · Hindi {hindi}] {unknownfield}', v), '🇬🇧🇮🇳 · Hindi Dual {unknownfield}');
  const s = formatStream(t, { baseUrl: 'https://x', encodedConfig: 'c', providerShort: 'TB', nameTemplate: '{provider} {res}', titleTemplate: '{title}' });
  assert.equal(s.name, 'TB 4K');
  assert.equal(s.title, t.displayTitle);
});

test('addon URLs are normalized to their base and capped', () => {
  assert.equal(addonBase('stremio://torrentio.strem.fun/abc/manifest.json'), 'https://torrentio.strem.fun/abc');
  assert.equal(addonBase('ftp://x/manifest.json'), null);
  const cfg = normalizeConfig({ addons: Array.from({ length: 9 }, (_, i) => `https://a${i}.example.com/manifest.json`) });
  assert.equal(cfg.addons.length, 5);
});

test('extra addon source: torrent streams only, per user, SSRF-checked', async (t) => {
  quiet(t);
  _setLookup(async (h) => (h === 'evil.example.com' ? [{ address: '192.168.0.10' }] : [{ address: '93.184.216.34' }]));
  t.after(() => _setLookup());
  const mock = mockFetch([
    [
      /good\.example\.com\/cfg\/stream\/series\/tt9400001%3A1%3A2\.json/,
      () => ({
        streams: [
          { infoHash: hash('A'), title: 'Show S01E02 1080p\n👤 12 💾 1.5 GB', fileIdx: 3 },
          { url: 'https://direct.example.com/file.mkv', title: 'direct link' },
          { infoHash: 'nothex', title: 'bad' },
        ],
      }),
    ],
  ]);
  t.after(() => mock.restore());
  const ctx = { type: 'series', id: 'tt9400001:1:2', user: { addons: ['https://good.example.com/cfg', 'https://evil.example.com/x'] } };
  const tasks = addons.tasks(ctx);
  assert.equal(tasks.length, 2);
  const out = await tasks[0].run();
  assert.equal(out.length, 1);
  assert.equal(out[0].infoHash, hash('a'));
  assert.equal(out[0].seeders, 12);
  assert.equal(out[0].byId, true);
  await assert.rejects(tasks[1].run(), { code: 'UNSAFE_URL' });
  assert.equal(mock.calls.filter((c) => c.url.includes('evil')).length, 0, 'never contacted');
  assert.deepEqual(parseAddonStreams(null, 'x'), []);
});

test('saving a config with a dangerous regex is refused with a clear message', () => {
  assert.throws(() => createStoredConfig({ provider: 'torbox', providerKey: 'fake', excludeRegex: '(a+)+' }), (err) => err instanceof ConfigError && /Must not match/.test(err.message));
});
