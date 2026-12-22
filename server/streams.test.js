// Characterization tests for getStreams: the exact Stremio stream objects
// (Debridio-style names and titles) and the ranking rules in filterAndSort.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getStreams, filterAndSort } from './addon.js';
import { decodeConfig, encodeConfig } from './config.js';
import { mockFetch, quiet, hash } from './test/fetch-mock.js';

const BIG = 'Big.Film.2024.2160p.WEB-DL.DV.HDR10+.Hindi.English.mkv';

test('getStreams builds Debridio-style stream objects for TorBox', async (t) => {
  quiet(t);
  const mock = mockFetch([
    [/cinemeta/, () => ({ meta: { name: 'Big Film', year: '2024' } })],
    [
      /torrentio.*tt9100001/,
      () => ({
        streams: [
          { infoHash: hash('a'), title: 'x\n👤 50 💾 8 GB', behaviorHints: { filename: BIG } },
          { infoHash: hash('b'), title: 'x\n👤 30 💾 2 GB', behaviorHints: { filename: 'Big.Film.2024.1080p.BluRay.x264.mkv' } },
        ],
      }),
    ],
    [/checkcached/, () => ({ data: [{ hash: hash('a'), files: [{ id: 1, name: `Big/${BIG}`, short_name: BIG, size: 8 * 1024 ** 3 }] }] })],
  ]);
  t.after(() => mock.restore());

  const cfg = decodeConfig(encodeConfig({ provider: 'torbox', providerKey: 'tb-key-streams-1' }));
  const streams = await getStreams({ type: 'movie', id: 'tt9100001', cfg, baseUrl: 'https://addon.test' });
  const encoded = encodeConfig(cfg);

  assert.deepEqual(streams, [
    {
      name: '[TB ⚡] \nDebridCore 4k DV|HDR10+',
      title: `${BIG}\n⚡ · 📺 4k · 💾 8.00 GB · 📡 9.5 Mbps · ⚙️ Torrentio\n🎞️ WEB-DL\n🗣️ 🇬🇧 English · 🇮🇳 Hindi (Dual)`,
      url: `https://addon.test/playback/${encoded}/${hash('a')}?id=tt9100001`,
      behaviorHints: { bingeGroup: `simpletv-${hash('a')}`, videoSize: 8 * 1024 ** 3, filename: BIG, cached: true },
    },
    {
      name: '[TB] \nDebridCore 1080p',
      title: `Big.Film.2024.1080p.BluRay.x264.mkv\n📺 1080p · 💾 2.00 GB · 📡 2.4 Mbps · 👤 30 · ⚙️ Torrentio\n🎞️ BluRay · AVC`,
      url: `https://addon.test/resolve/${encoded}/${hash('b')}?id=tt9100001`,
      behaviorHints: { bingeGroup: `simpletv-${hash('b')}`, videoSize: 2 * 1024 ** 3, filename: 'Big.Film.2024.1080p.BluRay.x264.mkv' },
    },
  ]);
  // Known gap (fixed in Phase 0d): the debrid key travels inside every resolve URL.
  assert.ok(Buffer.from(encoded, 'base64url').toString().includes('tb-key-streams-1'));
});

test('getStreams adds season/episode to the resolve URL and returns [] when nothing is found', async (t) => {
  quiet(t);
  const mock = mockFetch([
    [/cinemeta/, () => ({ meta: { name: 'Show X' } })],
    [/eztvx.*9100002/, () => ({ torrents: [{ hash: hash('c'), filename: 'Show.X.S02E05.720p.mkv', season: '2', episode: '5', seeds: 9 }] })],
  ]);
  t.after(() => mock.restore());
  const cfg = decodeConfig(encodeConfig({ provider: 'realdebrid', providerKey: 'rd-key' }));
  const [s] = await getStreams({ type: 'series', id: 'tt9100002:2:5', cfg, baseUrl: 'https://addon.test' });
  assert.equal(s.name, '[RD] \nDebridCore 720p');
  assert.ok(s.url.endsWith(`/${hash('c')}/2/5?id=tt9100002%3A2%3A5`));

  const none = await getStreams({ type: 'movie', id: 'tt9100003', cfg, baseUrl: 'https://addon.test' });
  assert.deepEqual(none, []);
});

test('filterAndSort ranking: resolution order, then preferred language, then cached, then seeders', () => {
  const cfg = decodeConfig(encodeConfig({ provider: 'torbox', providerKey: 'k', resolutions: ['1080p', '720p'], preferredLang: ['hindi'] }));
  const t = (c, title, seeders, size = 1e9) => ({ infoHash: hash(c), title, size, seeders, source: 'x' });
  const list = [
    t('1', 'Film 720p Hindi', 999),
    t('2', 'Film 1080p English', 999),
    t('3', 'Film 1080p Hindi x264', 1),
    t('4', 'Film 1080p Hindi x265', 1000),
    t('5', 'Film 1080p Hindi cached', 0),
    t('6', 'Film 2160p Hindi', 999),
  ];
  const cached = new Map([[hash('5'), true], [hash('3'), false], [hash('4'), false]]);
  const order = filterAndSort(list, cfg, cached).map((x) => x.infoHash[0]);
  // 2160p is not in the allow-list; cached Hindi 1080p first; English 1080p after all Hindi 1080p.
  assert.deepEqual(order, ['5', '4', '3', '2', '1']);
});

test('filterAndSort: size cap, uncached hiding and per-resolution cap', () => {
  const cfg = decodeConfig(
    encodeConfig({ provider: 'torbox', providerKey: 'k', maxSize: '2', maxReturnPerQuality: '1', disableUncached: true }),
  );
  const t = (c, title, size) => ({ infoHash: hash(c), title, size, seeders: 1, source: 'x' });
  const list = [t('1', 'Film 1080p', 3 * 1024 ** 3), t('2', 'Film 1080p', 1024 ** 3), t('3', 'Film 1080p', 1024 ** 3), t('4', 'Film 720p', 1)];
  const cached = new Map([[hash('3'), false]]);
  // '1' too big, '3' uncached, then one per resolution. Unknown cache state (null) is kept.
  assert.deepEqual(filterAndSort(list, cfg, cached).map((x) => x.infoHash[0]), ['2', '4']);
});

test('TV gets explicit audio claims even for generic filenames, never Hindi from an India flag alone', async t => {
  quiet(t);
  const mock = mockFetch([
    [/cinemeta/, () => ({meta:{name:"The Devil's Hour"}})],
    [/torrentio.*tt9800055/, () => ({streams:['🇩🇪 🇮🇳','Audio: Hindi + English','Subtitles: German 🇩🇪'].map((title,i)=>({
      infoHash:hash(String(i+1)),title,behaviorHints:{filename:'The.Devils.Hour.S01E01.1080p.MULTI.'+i+'.mkv'},
    }))})],
    [/checkcached/, () => ({data:['1','2','3'].map(n=>({hash:hash(n)}))})],
  ]);
  t.after(() => mock.restore());
  const cfg = decodeConfig(encodeConfig({provider:'torbox',providerKey:'flag-test',preferredLang:['hindi','german']}));
  const streams = await getStreams({type:'series',id:'tt9800055:1:1',cfg,baseUrl:'https://addon.test',useDb:false});
  assert.equal(streams.length,3);
  assert.match(streams[0].title,/Hindi/);
  assert.match(streams[1].title,/German/);
  assert.doesNotMatch(streams[1].title,/Hindi/);
  assert.doesNotMatch(streams[2].title,/German|Hindi/);
  assert.ok(streams.every(s=>s.url.includes('/playback/') && s.behaviorHints.cached));
});
