// Phase 5: backup debrid accounts and Jackett/Prowlarr (Torznab).
process.env.DB_PATH ??= ':memory:';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig, accounts } from './config.js';
import { getStreams } from './addon.js';
import torznab, { parseTorznab } from './sources/torznab.js';
import { mockFetch, quiet, hash } from './test/fetch-mock.js';

const realFetch = globalThis.fetch;
let server;
let base;
before(async () => {
  const { app } = await import('./index.js');
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('backup accounts: valid, distinct from the primary, at most two', () => {
  const cfg = normalizeConfig({
    provider: 'realdebrid',
    providerKey: 'rd',
    extraProviders: [
      { provider: 'realdebrid', providerKey: 'dup' },
      { provider: 'PREMIUMIZE', providerKey: ' pm ' },
      { provider: 'nope', providerKey: 'x' },
      { provider: 'torbox', providerKey: '' },
      { provider: 'torbox', providerKey: 'tb' },
      { provider: 'alldebrid', providerKey: 'ad' },
    ],
  });
  assert.deepEqual(cfg.extraProviders, [{ provider: 'premiumize', providerKey: 'pm' }, { provider: 'torbox', providerKey: 'tb' }]);
  assert.deepEqual(accounts(cfg).map((a) => a.provider), ['realdebrid', 'premiumize', 'torbox']);
});

test('a torrent cached only on the backup account plays from it (?p=1)', async (t) => {
  quiet(t);
  const mock = mockFetch([
    [/cinemeta/, () => ({ meta: { name: 'Multi Film', year: '2024' } })],
    [
      /torrentio.*tt9500001/,
      () => ({
        streams: [
          { infoHash: hash('a'), title: 'x\n👤 50 💾 8 GB', behaviorHints: { filename: 'Multi.Film.2024.2160p.WEB-DL.mkv' } },
          { infoHash: hash('b'), title: 'x\n👤 30 💾 2 GB', behaviorHints: { filename: 'Multi.Film.2024.1080p.WEB-DL.mkv' } },
        ],
      }),
    ],
    [/premiumize\.me\/api\/cache\/check/, (url) => ({ response: [...new URL(url).searchParams.getAll('items[]')].map((h) => h === hash('a')) })],
  ]);
  t.after(() => mock.restore());
  const cfg = normalizeConfig({ provider: 'realdebrid', providerKey: 'rd-key', extraProviders: [{ provider: 'premiumize', providerKey: 'pm-key' }] });
  const streams = await getStreams({ type: 'movie', id: 'tt9500001', cfg, baseUrl: 'https://addon.test', configToken: 'c_tok', useDb: false });
  const a = streams.find((s) => s.url.includes(hash('a')));
  const b = streams.find((s) => s.url.includes(hash('b')));
  assert.match(a.name, /^\[PM ⚡\]/);
  assert.ok(a.url.endsWith(`${hash('a')}?p=1`));
  assert.match(b.name, /^\[RD\]/);
  assert.ok(!b.url.includes('?p='));
});

test('resolve uses the account chosen by ?p and falls back to the primary for a bad index', async (t) => {
  quiet(t);
  const created = await realFetch(`${base}/api/config`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ config: { provider: 'realdebrid', providerKey: 'rd-key-555', extraProviders: [{ provider: 'premiumize', providerKey: 'pm-key-555' }] } }),
  }).then((r) => r.json());
  const id = created.manifestUrl.match(/(c_[A-Za-z0-9_-]+)\/manifest/)[1];
  const mock = mockFetch([
    [/premiumize\.me\/api\/transfer\/directdl/, () => ({ status: 'success', content: [{ path: 'Film/Film.2024.mkv', size: 5, stream_link: 'https://pm.example/stream.mkv' }] })],
    [/real-debrid/, () => ({ error: 'should not be called' })],
  ]);
  t.after(() => mock.restore());
  const res = await realFetch(`${base}/resolve/${id}/${hash('d')}?p=1`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), 'https://pm.example/stream.mkv');
  assert.ok(mock.calls.every((c) => !c.url.includes('real-debrid')));
});

test('editing keeps masked backup keys', async () => {
  const created = await realFetch(`${base}/api/config`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ config: { provider: 'torbox', providerKey: 'tb-key-777777', extraProviders: [{ provider: 'premiumize', providerKey: 'pm-key-777777' }] }, editPassword: 'secret1' }),
  }).then((r) => r.json());
  const id = created.manifestUrl.match(/(c_[A-Za-z0-9_-]+)\/manifest/)[1];
  const read = await realFetch(`${base}/api/config/${id}/read`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ editPassword: 'secret1' }) }).then((r) => r.json());
  assert.ok(!JSON.stringify(read).includes('pm-key-777777'), 'backup key is masked');
  const put = await realFetch(`${base}/api/config/${id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ config: read.config, editPassword: 'secret1' }) });
  assert.equal(put.status, 200);
  const { readForEdit } = await import('./config-store.js');
  assert.equal(readForEdit(id, 'secret1').extraProviders[0].providerKey, 'pm-key-777777');
});

const XML = `<?xml version="1.0"?><rss><channel>
<item><title>Film 2024 1080p WEB-DL Hindi</title><size>2147483648</size>
  <torznab:attr name="seeders" value="25"/><torznab:attr name="infohash" value="${hash('E').toUpperCase()}"/></item>
<item><title><![CDATA[Film & Co 2024 720p]]></title>
  <enclosure url="magnet:?xt=urn:btih:${hash('f')}&amp;dn=x" length="1000" type="application/x-bittorrent"/>
  <torznab:attr name="magneturl" value="magnet:?xt=urn:btih:${hash('f')}&amp;dn=x"/><torznab:attr name="seeders" value="3"/></item>
<item><title>No hash here</title><link>https://tracker/dl/1</link></item>
</channel></rss>`;

test('parseTorznab reads infohash or magnet, size and seeders', () => {
  const out = parseTorznab(XML, 'Jackett');
  assert.deepEqual(out, [
    { infoHash: hash('e'), title: 'Film 2024 1080p WEB-DL Hindi', size: 2147483648, seeders: 25, source: 'Jackett' },
    { infoHash: hash('f'), title: 'Film & Co 2024 720p', size: 1000, seeders: 3, source: 'Jackett' },
  ]);
});

test('torznab source: only with TORZNAB_URLS, searches by IMDb id first', async (t) => {
  delete process.env.TORZNAB_URLS;
  assert.equal(torznab.tasks({ type: 'movie', imdbId: 'tt1' }).length, 0);
  process.env.TORZNAB_URLS = 'http://jackett.lan:9117/api/v2.0/indexers/all/results/torznab/api?apikey=FAKEKEY, not-a-url';
  t.after(() => delete process.env.TORZNAB_URLS);
  const seen = [];
  globalThis.fetch = async (u) => {
    seen.push(String(u));
    return new Response(XML, { status: 200, headers: { 'content-type': 'application/xml' } });
  };
  t.after(() => (globalThis.fetch = realFetch));
  const [task, ...rest] = torznab.tasks({ type: 'series', imdbId: 'tt9500002', season: '01', episode: '03', episodeQuery: 'Show S01E03' });
  assert.equal(rest.length, 0);
  assert.equal(task.label, 'torznab:jackett.lan');
  const out = await task.run();
  assert.equal(out.length, 2);
  assert.equal(out[0].source, 'Jackett');
  const u = new URL(seen[0]);
  assert.equal(u.searchParams.get('t'), 'tvsearch');
  assert.equal(u.searchParams.get('imdbid'), 'tt9500002');
  assert.equal(u.searchParams.get('season'), '1');
  assert.equal(u.searchParams.get('ep'), '3');
  assert.equal(u.searchParams.get('apikey'), 'FAKEKEY');
});
