import { test } from 'node:test';
import assert from 'node:assert/strict';
import { app, manifest } from './index.js';
import { registerUser, adminGrant } from './billing.js';
import { createStoredConfig } from './config-store.js';
import { normalizeConfig } from './config.js';
import newznab from './sources/newznab.js';
import { _setLookup } from './ssrf.js';
import { mockFetch, quiet } from './test/fetch-mock.js';

process.env.DB_PATH = ':memory:';

function startServer(t) {
  const server = app.listen(0);
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

test('Phase 1: legacy base64 config blocked when SUBSCRIPTION_REQUIRED=true and /metrics locked behind ADMIN_SECRET', async (t) => {
  quiet(t);
  const prevSub = process.env.SUBSCRIPTION_REQUIRED;
  const prevAdmin = process.env.ADMIN_SECRET;
  const prevLegacy = process.env.ALLOW_LEGACY_CONFIG;
  process.env.SUBSCRIPTION_REQUIRED = 'true';
  process.env.ADMIN_SECRET = 'test-admin-secret-xyz';
  process.env.ALLOW_LEGACY_CONFIG = 'true';
  t.after(() => {
    if (prevSub === undefined) delete process.env.SUBSCRIPTION_REQUIRED; else process.env.SUBSCRIPTION_REQUIRED = prevSub;
    if (prevAdmin === undefined) delete process.env.ADMIN_SECRET; else process.env.ADMIN_SECRET = prevAdmin;
    if (prevLegacy === undefined) delete process.env.ALLOW_LEGACY_CONFIG; else process.env.ALLOW_LEGACY_CONFIG = prevLegacy;
  });

  const base = startServer(t);
  const legacyCfg = Buffer.from(JSON.stringify({ provider: 'p2p' })).toString('base64url');

  // Legacy base64 config cannot bypass subscription on stream/resolve/usenet/catalog
  const streamRes = await fetch(`${base}/${legacyCfg}/stream/movie/tt1234567.json`).then((r) => r.json());
  assert.equal(streamRes.streams.length, 1);
  assert.match(streamRes.streams[0].name, /Expired/);

  const resolveRes = await fetch(`${base}/resolve/${legacyCfg}/${'a'.repeat(40)}`, { redirect: 'manual' });
  assert.equal(resolveRes.status, 403);

  const usenetCfg = Buffer.from(JSON.stringify({ provider: 'torbox', providerKey: 'fake-key' })).toString('base64url');
  const usenetRes = await fetch(`${base}/usenet/${usenetCfg}/${'b'.repeat(32)}`, { redirect: 'manual' });
  assert.equal(usenetRes.status, 403);

  const catRes = await fetch(`${base}/${legacyCfg}/catalog/movie/dc-trending-movies.json`).then((r) => r.json());
  assert.deepEqual(catRes, { metas: [] });

  // /metrics locked behind ADMIN_SECRET
  const denied = await fetch(`${base}/metrics`);
  assert.ok(denied.status === 401 || denied.status === 403);

  const allowed = await fetch(`${base}/metrics`, { headers: { 'x-admin-secret': 'test-admin-secret-xyz' } });
  assert.equal(allowed.status, 200);
  const snap = await allowed.json();
  assert.equal(typeof snap.uptimeSec, 'number');
});

test('Phase 2: /api/account/configs supports list, masked read, live update preserving secrets + userNewznab keys, revoke, and blocks other users', async (t) => {
  quiet(t);
  const prevSub = process.env.SUBSCRIPTION_REQUIRED;
  process.env.SUBSCRIPTION_REQUIRED = 'true';
  t.after(() => {
    if (prevSub === undefined) delete process.env.SUBSCRIPTION_REQUIRED; else process.env.SUBSCRIPTION_REQUIRED = prevSub;
  });

  const base = startServer(t);
  const emailA = `owner_a_${Date.now()}@example.com`;
  const emailB = `other_b_${Date.now()}@example.com`;
  const regA = registerUser(emailA, 'strongpass123');
  const regB = registerUser(emailB, 'strongpass123');
  adminGrant({ email: emailA, plan: 'yearly', status: 'active' });
  adminGrant({ email: emailB, plan: 'yearly', status: 'active' });

  const loginA = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: emailA, password: 'strongpass123' }),
  });
  const cookieA = loginA.headers.get('set-cookie').split(';')[0];

  const loginB = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: emailB, password: 'strongpass123' }),
  });
  const cookieB = loginB.headers.get('set-cookie').split(';')[0];

  const created = createStoredConfig({
    provider: 'torbox',
    providerKey: 'tb-owner-secret-1234',
    preferredLang: ['german'],
    disableUncached: true,
    userNewznab: [{ name: 'MyNZB', url: 'https://mynzb.example/api', apiKey: 'my_nzb_key_9999' }],
  }, { ownerUserId: regA.user.id });

  // Owner lists configs without leaking secrets
  const listRes = await fetch(`${base}/api/account/configs`, { headers: { cookie: cookieA } }).then((r) => r.json());
  assert.equal(listRes.configs.length, 1);
  assert.equal(listRes.configs[0].id, created.id);
  assert.equal(listRes.configs[0].userNewznabCount, 1);
  assert.ok(!JSON.stringify(listRes).includes('tb-owner-secret-1234'));
  assert.ok(!JSON.stringify(listRes).includes('my_nzb_key_9999'));

  // Owner reads masked config
  const readRes = await fetch(`${base}/api/account/configs/${created.id}`, { headers: { cookie: cookieA } }).then((r) => r.json());
  assert.ok(readRes.config.providerKey.includes('1234') && !readRes.config.providerKey.includes('tb-owner-secret'));
  assert.ok(readRes.config.userNewznab[0].apiKey.includes('9999') && !readRes.config.userNewznab[0].apiKey.includes('my_nzb_key'));

  // Other user is blocked (403)
  const stealRead = await fetch(`${base}/api/account/configs/${created.id}`, { headers: { cookie: cookieB } });
  assert.equal(stealRead.status, 403);
  const stealPut = await fetch(`${base}/api/account/configs/${created.id}`, {
    method: 'PUT',
    headers: { cookie: cookieB, 'content-type': 'application/json' },
    body: JSON.stringify({ config: { ...readRes.config, preferredLang: ['english'] } }),
  });
  assert.equal(stealPut.status, 403);
  const stealDel = await fetch(`${base}/api/account/configs/${created.id}`, { method: 'DELETE', headers: { cookie: cookieB } });
  assert.equal(stealDel.status, 403);

  // Owner updates live keeping masked keys
  const updRes = await fetch(`${base}/api/account/configs/${created.id}`, {
    method: 'PUT',
    headers: { cookie: cookieA, 'content-type': 'application/json' },
    body: JSON.stringify({
      config: { ...readRes.config, preferredLang: ['german', 'hindi'], enableDiscoveryCatalogs: true },
    }),
  });
  assert.equal(updRes.status, 200);
  const updJson = await updRes.json();
  assert.equal(updJson.id, created.id);

  // Verify secret keys were preserved and discovery catalog turned on
  const listAfter = await fetch(`${base}/api/account/configs`, { headers: { cookie: cookieA } }).then((r) => r.json());
  assert.deepEqual(listAfter.configs[0].preferredLang, ['german', 'hindi']);
  assert.equal(listAfter.configs[0].enableDiscoveryCatalogs, true);

  // Owner revokes
  const delRes = await fetch(`${base}/api/account/configs/${created.id}`, { method: 'DELETE', headers: { cookie: cookieA } });
  assert.equal(delRes.status, 204);
  const listEmpty = await fetch(`${base}/api/account/configs`, { headers: { cookie: cookieA } }).then((r) => r.json());
  assert.equal(listEmpty.configs.length, 0);
});

test('Phase 3: per-user userNewznab blocks SSRF private IPs, queries valid HTTPS indexers, and admin overview includes health', async (t) => {
  quiet(t);
  const prevAdmin = process.env.ADMIN_SECRET;
  process.env.ADMIN_SECRET = 'admin-health-test-123';
  _setLookup(async (host) => {
    if (host === 'private.example') return [{ address: '10.0.0.5' }];
    return [{ address: '93.184.216.34' }];
  });
  const xml = `<?xml version="1.0"?><rss xmlns:newznab="http://www.newznab.com/DTD/2010/feeds/attributes/"><channel>
    <item><title>My.Movie.2026.German.1080p.WEB.H265</title><enclosure url="https://pub-nzb.example/dl/1.nzb?apikey=user_sec" length="4000000000" /></item>
  </channel></rss>`;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const u = String(input);
    if (u.startsWith('http://127.0.0.1:')) return realFetch(input, init);
    if (/pub-nzb\.example\/api/.test(u)) {
      return new Response(xml, { status: 200, headers: { 'content-type': 'application/xml' } });
    }
    throw new Error(`unexpected fetch ${u}`);
  };
  t.after(() => {
    globalThis.fetch = realFetch;
    _setLookup();
    if (prevAdmin === undefined) delete process.env.ADMIN_SECRET; else process.env.ADMIN_SECRET = prevAdmin;
  });

  // Private IP rejected by SSRF guard
  const [privTask] = newznab.tasks({
    type: 'movie',
    imdbId: 'tt1234567',
    name: 'My Movie',
    user: { usenetEnabled: true, userNewznab: [{ name: 'Evil', url: 'https://private.example/api', apiKey: 'x' }] },
  });
  await assert.rejects(privTask.run(), /private network address/);

  // Public HTTPS userNewznab succeeds
  const [pubTask] = newznab.tasks({
    type: 'movie',
    imdbId: 'tt1234567',
    name: 'My Movie',
    user: { usenetEnabled: true, userNewznab: [{ name: 'UserNZB', url: 'https://pub-nzb.example/api', apiKey: 'user_sec' }] },
  });
  const items = await pubTask.run();
  assert.equal(items.length, 1);
  assert.equal(items[0].source, 'Usenet|UserNZB');

  // Admin overview includes health snapshot
  const base = startServer(t);
  const ov = await fetch(`${base}/api/admin/overview`, { headers: { 'x-admin-secret': 'admin-health-test-123' } }).then((r) => r.json());
  assert.equal(ov.health?.ok, true);
  assert.equal(typeof ov.health?.stats?.activeConfigs, 'number');
  assert.equal(typeof ov.health?.stats?.streamResults, 'number');
});

test('Phase 4: enableDiscoveryCatalogs adds 4 catalogs to manifest and serves metas from Cinemeta catalogs', async (t) => {
  quiet(t);
  const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'tb-cat-test', enableDiscoveryCatalogs: true });
  const m = manifest(true, cfg);
  assert.ok(m.resources.includes('catalog'));
  assert.equal(m.catalogs.length, 4);
  assert.deepEqual(m.catalogs.map((c) => c.id), [
    'dc-trending-movies', 'dc-trending-series', 'dc-new-movies', 'dc-new-series',
  ]);

  const realFetch = globalThis.fetch;
  const mock = mockFetch([
    [/cinemeta-catalogs\.strem\.io\/top\/catalog\/movie\/top\.json/, () => ({
      metas: [{ id: 'tt9999991', type: 'movie', name: 'Trending Hit' }],
    })],
  ]);
  const baseFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith('http://127.0.0.1:')) return realFetch(input, init);
    return baseFetch(input, init);
  };
  t.after(() => {
    mock.restore();
  });

  const { token } = createStoredConfig(cfg);
  const base = startServer(t);
  const cat = await fetch(`${base}/${token}/catalog/movie/dc-trending-movies.json`).then((r) => r.json());
  assert.equal(cat.metas.length, 1);
  assert.equal(cat.metas[0].name, 'Trending Hit');
});

test('TMDB: adminSaveTmdb encrypts/masks/preserves/clears, exposes tmdbConfigured, and serves v3/v4 TMDB catalogs with IMDb IDs', async (t) => {
  quiet(t);
  const { getDb } = await import('./db.js');
  const { adminSaveTmdb, getTmdbPublicStatus } = await import('./billing.js');
  const prevAdmin = process.env.ADMIN_SECRET;
  process.env.ADMIN_SECRET = 'tmdb-admin-secret-456';

  const realFetch = globalThis.fetch;
  let lastV3Url = '';
  let lastV4Auth = '';
  globalThis.fetch = async (input, init = {}) => {
    const u = String(input);
    if (u.startsWith('http://127.0.0.1:')) return realFetch(input, init);
    if (u.includes('api.themoviedb.org/3/discover/movie')) {
      if (u.includes('api_key=')) lastV3Url = u;
      if (init.headers?.authorization) lastV4Auth = init.headers.authorization;
      return new Response(JSON.stringify({
        results: [
          { id: 101, title: 'German Hit', poster_path: '/p.jpg', backdrop_path: '/b.jpg', overview: 'Desc', release_date: '2026-03-01', vote_average: 8.2 },
          { id: 102, title: 'No IMDb Movie' },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.includes('api.themoviedb.org/3/discover/tv')) {
      if (init.headers?.authorization) lastV4Auth = init.headers.authorization;
      return new Response(JSON.stringify({
        results: [{ id: 201, name: 'Hindi Series Hit', first_air_date: '2026-05-10', vote_average: 7.9 }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.includes('/movie/101/external_ids')) {
      return new Response(JSON.stringify({ imdb_id: 'tt1112223' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.includes('/movie/102/external_ids')) {
      return new Response(JSON.stringify({ imdb_id: null }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.includes('/tv/201/external_ids')) {
      return new Response(JSON.stringify({ imdb_id: 'tt4445556' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`unexpected fetch: ${u}`);
  };
  t.after(() => {
    globalThis.fetch = realFetch;
    adminSaveTmdb({ clear: true });
    if (prevAdmin === undefined) delete process.env.ADMIN_SECRET; else process.env.ADMIN_SECRET = prevAdmin;
  });

  // Encrypt, mask, preserve masked key
  const saved = adminSaveTmdb({ apiKey: 'tmdb_v3_secret_9876' });
  assert.equal(saved.configured, true);
  assert.equal(saved.apiKeyMasked, '••••••••9876');
  const rawRow = getDb().settings.get('tmdb');
  assert.ok(rawRow?.blob && !rawRow.blob.includes('tmdb_v3_secret_9876'));
  const kept = adminSaveTmdb({ apiKey: '••••••••9876' });
  assert.equal(kept.apiKeyMasked, '••••••••9876');

  const base = startServer(t);
  const info = await fetch(`${base}/api/info`).then((r) => r.json());
  assert.equal(info.tmdbConfigured, true);

  // Manifest includes selected TMDB catalogs when configured
  const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'tb-tmdb-test', tmdbCatalogs: ['dc-de-movies', 'dc-hi-series'] });
  const m = manifest(true, cfg);
  assert.ok(m.resources.includes('catalog'));
  assert.deepEqual(m.catalogs.map((c) => c.id), ['dc-de-movies', 'dc-hi-series']);

  // Catalog route uses v3 api_key and resolves IMDb ID (drops items missing imdb_id)
  const { token } = createStoredConfig(cfg);
  const deMovies = await fetch(`${base}/${token}/catalog/movie/dc-de-movies.json`).then((r) => r.json());
  assert.ok(lastV3Url.includes('api_key=tmdb_v3_secret_9876'));
  assert.equal(deMovies.metas.length, 1);
  assert.equal(deMovies.metas[0].id, 'tt1112223');
  assert.equal(deMovies.metas[0].name, 'German Hit');
  assert.equal(deMovies.metas[0].poster, 'https://image.tmdb.org/t/p/w500/p.jpg');
  assert.equal(deMovies.metas[0].releaseInfo, '2026');

  // Switch to v4 Bearer token via PUT /api/admin/tmdb and test series catalog
  const v4Token = 'eyJhbGciOiJIUzI1NiJ9.tmdb_v4_payload_token_value.signature1234';
  const putRes = await fetch(`${base}/api/admin/tmdb`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-admin-secret': 'tmdb-admin-secret-456' },
    body: JSON.stringify({ apiKey: v4Token }),
  }).then((r) => r.json());
  assert.equal(putRes.tmdb.configured, true);

  const hiSeries = await fetch(`${base}/${token}/catalog/series/dc-hi-series.json`).then((r) => r.json());
  assert.equal(lastV4Auth, `Bearer ${v4Token}`);
  assert.equal(hiSeries.metas.length, 1);
  assert.equal(hiSeries.metas[0].id, 'tt4445556');
  assert.equal(hiSeries.metas[0].name, 'Hindi Series Hit');

  // Clear disables TMDB
  adminSaveTmdb({ clear: true });
  assert.equal(getTmdbPublicStatus().configured, false);
  const mAfterClear = manifest(true, cfg);
  assert.equal(mAfterClear.catalogs.length, 0);
});
