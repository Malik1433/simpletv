import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig, isUsable, PROVIDERS, safeHttpUrl } from './config.js';
import { wrapProxyUrl } from './proxy.js';
import { decodeXml } from './sources/util.js';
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
  assert.equal(safeHttpUrl('https://u:p@proxy.test'), '');
  assert.equal(safeHttpUrl('javascript:alert(1)'), '');
  assert.equal(wrapProxyUrl(raw, { proxyType: 'mediaflow', proxyUrl: 'javascript:alert(1)', proxyPassword: 'pw' }), raw);
  assert.equal(wrapProxyUrl(raw, { proxyType: 'mediaflow', proxyUrl: 'https://u:p@proxy.test', proxyPassword: 'pw' }), raw);
});

test('decodeXml decodes &amp; last to avoid double-unescaping', () => {
  assert.equal(decodeXml('&amp;lt;tag&amp;gt; &lt;b&gt; &apos;ok&apos;'), "&lt;tag&gt; <b> 'ok'");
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

import { parseLanguages } from './parse.js';
import { parseStremThruXml } from './sources/stremthru-torz.js';
import { parseTorrentsDbStreams } from './sources/torrentsdb.js';
import { parsePeerflixStreams } from './sources/peerflix.js';
import { parseNyaaRss } from './sources/nyaa.js';

test('parseLanguages extracts spaced 3-letter Indian audio tags', () => {
  const langs = parseLanguages('Pushpa.2.2024.4K.HEVC.[Tam + Tel + Hin + Mal + Kan].DDP5.1.ESub.mkv');
  for (const expected of ['tamil', 'telugu', 'hindi', 'malayalam', 'kannada']) {
    assert.ok(langs.includes(expected), `missing ${expected} in ${langs.join(',')}`);
  }
  assert.ok(!langs.includes('english'), 'ESub must not be counted as English audio');
});

test('formatStream shows paired flag+name audio, tech line, and separate subtitles', () => {
  const [stream] = enrich([{
    infoHash: H1,
    title: 'Big.Movie.2024.2160p.WEB-DL.HEVC.DDP5.1.Hindi.English.ESub.mkv',
    size: 10 * GB,
    seeders: 40,
    source: 'TorrentsDB|TGx',
  }], { cachedMap: new Map([[H1, true]]), runtimeMin: 120 });
  const out = formatStream(stream, { baseUrl: 'https://addon.test', encodedConfig: 'cfg', providerShort: 'RD' });
  assert.match(out.title, /⚙️ TorrentsDB\|TGx/);
  assert.match(out.title, /🎞️ WEB-DL · HEVC · 🔊 DD\+ 5\.1/);
  assert.match(out.title, /🗣️ 🇬🇧 English · 🇮🇳 Hindi \(Dual\)/);
  assert.match(out.title, /📝 Subs: English/);
});

test('StremThru Torznab XML, TorrentsDB, Peerflix, and Nyaa RSS parsers work cleanly', () => {
  const st = parseStremThruXml(`
    <rss><channel>
      <item><title>Invalid Magnet</title></item>
      <item>
        <title>Dune.Part.Two.2024.2160p.Remux.HEVC.mkv</title>
        <guid>${H1}</guid>
        <enclosure length="68700102921" />
        <torznab:attr name="indexername" value="1337x" />
        <torznab:attr name="seeders" value="42" />
      </item>
    </channel></rss>
  `);
  assert.equal(st.length, 1);
  assert.equal(st[0].infoHash, H1);
  assert.equal(st[0].size, 68700102921);
  assert.equal(st[0].seeders, 42);
  assert.equal(st[0].source, 'StremThru|1337x');

  const tdb = parseTorrentsDbStreams([{
    infoHash: H2,
    title: 'Dune.2024.1080p.WEB-DL.mkv\n👤 120 💾 8.5 GB ⚙️ rargb',
  }]);
  assert.equal(tdb.length, 1);
  assert.equal(tdb[0].seeders, 120);
  assert.equal(tdb[0].source, 'TorrentsDB|rargb');
  assert.ok(tdb[0].size > 8 * GB);

  const pf = parsePeerflixStreams([{
    infoHash: H3,
    description: 'Dune 2024 4K\n🇪🇸\n👤 45 💾 30 GB',
    seed: 45,
    sizebytes: 30 * GB,
  }]);
  assert.equal(pf.length, 1);
  assert.equal(pf[0].source, 'Peerflix');
  assert.deepEqual(pf[0].audioLabels, ['Spanish']);

  const ny = parseNyaaRss(`
    <rss><channel><item>
      <title>[SubsPlease] Attack on Titan - 01 (1080p).mkv</title>
      <nyaa:infoHash>${H1}</nyaa:infoHash>
      <nyaa:size>1.4 GiB</nyaa:size>
      <nyaa:seeders>99</nyaa:seeders>
    </item></channel></rss>
  `);
  assert.equal(ny.length, 1);
  assert.equal(ny[0].infoHash, H1);
  assert.equal(ny[0].seeders, 99);
  assert.equal(ny[0].source, 'Nyaa');
});

import { detectGerman } from './lang.js';
import { parseTheRarbg } from './sources/therarbg.js';
import { parseTorrentDownloadsRss } from './sources/torrentdownloads.js';
import { parseLimeTorrentsRss } from './sources/limetorrents.js';
import { parseBitsearchHtml } from './sources/bitsearch.js';

test('TheRarBG, TorrentDownloads, LimeTorrents, and Bitsearch parsers work cleanly', () => {
  const trb = parseTheRarbg({ results: [{ h: H1.toUpperCase(), n: 'Inception.2010.German.DL.1080p.BluRay.mkv', s: 9 * GB, se: 15 }] });
  assert.equal(trb.length, 1);
  assert.equal(trb[0].infoHash, H1);
  assert.equal(trb[0].seeders, 15);
  assert.equal(trb[0].source, 'TheRarBG');

  const td = parseTorrentDownloadsRss(`
    <rss><channel><item>
      <title>Inception German AC3D DL 1080p</title>
      <size>8589934592</size>
      <seeders>12</seeders>
      <info_hash>${H2}</info_hash>
    </item></channel></rss>
  `);
  assert.equal(td.length, 1);
  assert.equal(td[0].infoHash, H2);
  assert.equal(td[0].seeders, 12);
  assert.equal(td[0].source, 'TorrentDownloads');

  const lime = parseLimeTorrentsRss(`
    <rss><channel><item>
      <title>Dark S01 German DL 1080p</title>
      <size>4294967296</size>
      <description>Seeds: 7 , Leechers 2</description>
      <enclosure url="https://itorrents.net/torrent/${H3.toUpperCase()}.torrent?title=Dark" />
    </item></channel></rss>
  `);
  assert.equal(lime.length, 1);
  assert.equal(lime[0].infoHash, H3);
  assert.equal(lime[0].seeders, 7);
  assert.equal(lime[0].source, 'LimeTorrents');

  const bs = parseBitsearchHtml(`
    <a href="magnet:?xt&#x3D;urn:btih:${H1.toUpperCase()}&amp;dn&#x3D;%5Bbitsearch.to%5D%20Inception.2010.German.1080p">Magnet</a>
    <a href="magnet:?xt&#x3D;urn:btih:${H2.toUpperCase()}&amp;dn&#x3D;%5Bbitsearch.eu%5D%20Dark.S01E01.German.1080p">Magnet2</a>
    <a href="magnet:?xt&#x3D;urn:btih:${H1.toUpperCase()}&amp;dn&#x3D;dup">Dup</a>
  `);
  assert.equal(bs.length, 2);
  assert.equal(bs[0].infoHash, H1);
  assert.equal(bs[0].title, 'Inception.2010.German.1080p');
  assert.equal(bs[0].source, 'Bitsearch');
  assert.equal(bs[1].infoHash, H2);
  assert.equal(bs[1].title, 'Dark.S01E01.German.1080p');
});

test('detectGerman classifies DL/LD/Dub/Original and formatStream displays it clearly', () => {
  assert.equal(detectGerman('Inception.2010.German.DL.1080p.BluRay.x264').kind, 'dual');
  assert.equal(detectGerman('Inception.2010.German.LD.DVDRip.XviD').kind, 'line');
  assert.equal(detectGerman('Breaking.Bad.S05E12.German.Dubbed.HDTV').kind, 'dubbed');
  assert.equal(detectGerman('Dark.S01E01.German.1080p.NF.WEB-DL', { originCountry: 'Germany' }).kind, 'original');
  assert.equal(detectGerman('Movie.2024.1080p.GER.Subs').kind, 'subs');

  const [stream] = enrich([{
    infoHash: H1,
    title: 'Inception.2010.German.DL.1080p.BluRay.x264.mkv',
    size: 8 * GB,
    seeders: 20,
    source: 'TorrentDownloads',
  }], { cachedMap: new Map([[H1, true]]), runtimeMin: 148 });
  const out = formatStream(stream, { baseUrl: 'https://addon.test', encodedConfig: 'cfg', providerShort: 'RD' });
  assert.match(out.title, /🇩🇪 German \(Dual\)/);
});

import { cleanDisplayTitle } from './parse.js';

test('cleanDisplayTitle and bengali regex avoid false matches', () => {
  assert.equal(
    cleanDisplayTitle('www.1TamilMV.re - Pushpa 2 The Rule (2024) 4K.mkv'),
    'Pushpa 2 The Rule (2024) 4K.mkv',
  );
  assert.equal(
    cleanDisplayTitle('www.torrent.to...Verblendung.2009.German.AC3.BDRip.XviD-iNCEPTiON'),
    'www.torrent.to...Verblendung.2009.German.AC3.BDRip.XviD-iNCEPTiON',
  );
  assert.ok(!parseLanguages('Dune.Part.Two.2024.2160p.WEB-DL.ENG.HINDI.H265.MP4-BEN.THE.MEN.mp4').includes('bengali'));
  assert.ok(parseLanguages('Movie.2024.1080p.[Hin + Ben].mkv').includes('bengali'));
});

import { matchesEpisode, pickFile } from './parse.js';
import stremthruTorz from './sources/stremthru-torz.js';

test('German Staffel/Folge packs, ┈➤ separator cleanup, and StremThru season-pack tasks work', () => {
  assert.equal(matchesEpisode('Dark.Staffel.01.German.1080p', 1, 5), true);
  assert.equal(matchesEpisode('Dark.Staffel.01.German.1080p', 2, 5), false);
  assert.equal(matchesEpisode('Dark.Staffel.1-3.German', 2, 1), true);
  assert.equal(matchesEpisode('Dark.Staffel.1-3.German', 4, 1), false);
  assert.equal(matchesEpisode('Dark.Alle.Staffeln.German', 3, 2), true);

  const picked = pickFile([
    { id: 1, name: 'Folge 04.mkv', path: 'Dark/Staffel 01/Folge 04.mkv', size: 100 },
    { id: 2, name: 'Folge 05.mkv', path: 'Dark/Staffel 01/Folge 05.mkv', size: 100 },
  ], { season: 1, episode: 5, strict: true });
  assert.equal(picked?.id, 2);

  assert.equal(
    cleanDisplayTitle('Tulsa King S01E01 GERMAN DL 2160P WEB H265-RiLE ┈➤ tulsa king s01e01 german dl 2160p web h265-rile mkv'),
    'tulsa king s01e01 german dl 2160p web h265-rile mkv',
  );

  const tasks = stremthruTorz.tasks({ type: 'series', imdbId: 'tt16358384', season: '1', episode: '4' });
  assert.equal(tasks.length, 2);
  assert.deepEqual(tasks.map((t) => t.label), ['stremthru-torz', 'stremthru-pack']);
});
