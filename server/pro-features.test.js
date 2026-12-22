import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig, isUsable, PROVIDERS } from './config.js';
import { wrapProxyUrl } from './proxy.js';
import { is3D, calcBitrateMbps } from './parse.js';
import { enrich } from './pipeline/enrich.js';
import { applyFilters } from './pipeline/filter.js';
import { dedupe } from './pipeline/dedupe.js';
import { limitStreams } from './pipeline/limit.js';
import { renderTemplate, templateValues } from './pipeline/template.js';
import { formatStream } from './pipeline/format.js';
import { openDb } from './db.js';
import { manifest } from './index.js';

const H1 = 'a'.repeat(40);
const H2 = 'b'.repeat(40);
const H3 = 'c'.repeat(40);
const GB = 1024 ** 3;

test('providers include EasyDebrid, Offcloud, and Direct P2P', () => {
  assert.equal(PROVIDERS.easydebrid, 'EasyDebrid');
  assert.equal(PROVIDERS.offcloud, 'Offcloud');
  assert.equal(PROVIDERS.p2p, 'Direct P2P (No Debrid)');
  const p2pCfg = normalizeConfig({ provider: 'p2p', providerKey: '' });
  assert.equal(isUsable(p2pCfg), true);
  const edCfg = normalizeConfig({ provider: 'easydebrid', providerKey: '' });
  assert.equal(isUsable(edCfg), false);
  const edOk = normalizeConfig({ provider: 'easydebrid', providerKey: 'tok' });
  assert.equal(isUsable(edOk), true);
});

test('normalizeConfig handles Pro fields and strips invalid values', () => {
  const cfg = normalizeConfig({
    provider: 'realdebrid',
    providerKey: 'k',
    maxSizeEpisode: 4.5,
    maxTotalResults: 12,
    excludeAudio: ['DTS', 'TrueHD', 'INVALID'],
    exclude3D: true,
    excludePacks: true,
    excludeUnknownSize: true,
    dedupeMode: 'hash',
    proxyType: 'mediaflow',
    proxyUrl: 'https://proxy.example.com/',
    proxyPassword: 'secret',
    useStremThruCache: true,
    enableCatalog: true,
    extraProviders: [{ provider: 'p2p', providerKey: 'x' }, { provider: 'torbox', providerKey: 'tb' }],
  });
  assert.equal(cfg.maxSizeEpisode, 4.5);
  assert.equal(cfg.maxTotalResults, 12);
  assert.deepEqual(cfg.excludeAudio, ['DTS', 'TrueHD']);
  assert.equal(cfg.exclude3D, true);
  assert.equal(cfg.excludePacks, true);
  assert.equal(cfg.excludeUnknownSize, true);
  assert.equal(cfg.dedupeMode, 'hash');
  assert.equal(cfg.proxyType, 'mediaflow');
  assert.equal(cfg.proxyUrl, 'https://proxy.example.com');
  assert.equal(cfg.proxyPassword, 'secret');
  assert.equal(cfg.useStremThruCache, true);
  assert.equal(cfg.enableCatalog, true);
  assert.deepEqual(cfg.extraProviders, [{ provider: 'torbox', providerKey: 'tb' }]);
});

test('wrapProxyUrl handles MediaFlow, StremThru, and pass-through', () => {
  const raw = 'https://cdn.debrid.test/file.mkv';
  assert.equal(wrapProxyUrl(raw, {}), raw);
  assert.equal(
    wrapProxyUrl(raw, { proxyType: 'mediaflow', proxyUrl: 'https://mfp.test/', proxyPassword: 'pw' }),
    `https://mfp.test/proxy/stream?d=${encodeURIComponent(raw)}&api_password=pw`,
  );
  assert.equal(
    wrapProxyUrl(raw, { proxyType: 'stremthru', proxyUrl: 'https://st.test', proxyPassword: 'tok' }),
    `https://st.test/v0/proxy?url=${encodeURIComponent(raw)}&token=tok`,
  );
});

test('is3D and calcBitrateMbps parse correctly', () => {
  assert.equal(is3D('Avatar.2009.1080p.BluRay.HSBS.3D.mkv'), true);
  assert.equal(is3D('Avatar.2009.1080p.BluRay.x264.mkv'), false);
  const mbps = calcBitrateMbps(7.2 * 1024 ** 3, 120);
  assert.ok(mbps > 8 && mbps < 9);
  assert.equal(calcBitrateMbps(0, 120), 0);
});

test('applyFilters enforces maxSizeEpisode, excludeAudio, exclude3D, excludePacks, excludeUnknownSize', () => {
  const torrents = [
    { infoHash: H1, title: 'Show.S01E01.1080p.WEB-DL.DDP5.1.mkv', size: 6 * GB, seeders: 10, source: 'X' },
    { infoHash: H2, title: 'Show.S01E01.1080p.BluRay.DTS.3D.HSBS.mkv', size: 2 * GB, seeders: 20, source: 'X' },
    { infoHash: H3, title: 'Show.S01E01.1080p.WEB-DL.AAC.mkv', size: 0, seeders: 5, source: 'X' },
  ];
  const enriched = enrich(torrents, { season: 1, episode: 1 });
  enriched[0].isPack = true;
  const cfg = normalizeConfig({
    provider: 'realdebrid',
    providerKey: 'k',
    maxSize: 20,
    maxSizeEpisode: 4,
    excludeAudio: ['DTS'],
    exclude3D: true,
    excludePacks: true,
    excludeUnknownSize: true,
  });
  assert.equal(applyFilters(enriched, cfg, { isEpisode: true }).length, 0);
  assert.equal(applyFilters(enriched, normalizeConfig({ provider: 'realdebrid', providerKey: 'k', maxSize: 20, maxSizeEpisode: 4 }), { isEpisode: true }).length, 2);
  assert.equal(applyFilters(enriched, normalizeConfig({ provider: 'realdebrid', providerKey: 'k', maxSize: 20, maxSizeEpisode: 4 }), { isEpisode: false }).length, 3);
});

test('dedupe modes (smart, hash, none) and limitStreams', () => {
  const list = [
    { infoHash: H1, title: 'Movie.2024.1080p.WEB-DL.mkv', displayTitle: 'Movie.2024.1080p.WEB-DL.mkv', size: 2 * GB, resolution: '1080p', seeders: 10, cached: false },
    { infoHash: H2, title: 'Movie.2024.1080p.WEB-DL.mkv', displayTitle: 'Movie.2024.1080p.WEB-DL.mkv', size: 2 * GB, resolution: '1080p', seeders: 50, cached: true },
    { infoHash: H3, title: 'Other.2024.1080p.WEB-DL.mkv', displayTitle: 'Other.2024.1080p.WEB-DL.mkv', size: 3 * GB, resolution: '1080p', seeders: 5, cached: true },
  ];
  assert.equal(dedupe(list, 'smart').length, 2);
  assert.equal(dedupe(list, 'hash').length, 3);
  assert.equal(dedupe(list, 'none').length, 3);
  assert.equal(limitStreams(list, { maxPerResolution: 3, maxTotal: 2 }).length, 2);
});

test('template renders {bitrate} and formatStream emits infoHash for P2P', () => {
  const [stream] = enrich([{ infoHash: H1, title: 'Movie.2024.2160p.WEB-DL.HEVC.mkv', size: 12 * GB, seeders: 30, source: 'TPB' }], { runtimeMin: 120 });
  const vals = templateValues(stream, { providerShort: 'P2P' });
  assert.match(vals.bitrate, /Mbps$/);
  const txt = renderTemplate('{size} · {bitrate}', vals);
  assert.match(txt, /12\.00 GB · \d+\.\d Mbps/);

  const out = formatStream(stream, { baseUrl: 'https://addon.test', encodedConfig: 'cfg', providerShort: 'P2P' });
  assert.equal(out.infoHash, H1);
  assert.equal(out.url, undefined);
});

test('local SQLite shared cache and manifest catalog toggle', () => {
  const db = openDb(':memory:');
  db.cache.set('realdebrid', 'shared', [[H1, true]]);
  const got = db.cache.get('realdebrid', 'shared', [H1, H2], { maxAgeMs: 60_000 });
  assert.equal(got.get(H1)?.cached, true);
  assert.equal(got.has(H2), false);
  db.close();

  const off = manifest(true, normalizeConfig({ provider: 'realdebrid', providerKey: 'k', enableCatalog: false }));
  assert.deepEqual(off.resources, ['stream']);
  assert.deepEqual(off.catalogs, []);

  const on = manifest(true, normalizeConfig({ provider: 'realdebrid', providerKey: 'k', enableCatalog: true }));
  assert.deepEqual(on.resources, ['stream', 'catalog']);
  assert.equal(on.catalogs[0]?.id, 'debridcore-library');

  const p2p = manifest(true, normalizeConfig({ provider: 'p2p', enableCatalog: true }));
  assert.deepEqual(p2p.resources, ['stream']);
});
