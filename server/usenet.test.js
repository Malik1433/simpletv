import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { getDb } from './db.js';
import { parseNewznab, registerNzb, getNzbEntry } from './sources/newznab.js';
import { adminSaveIndexers, getIndexersPublicStatus, registerUser, adminGrant } from './billing.js';
import { getProvider } from './debrid.js';
import { getStreams } from './addon.js';
import { normalizeConfig } from './config.js';
import { mockFetch, reply, quiet, hash } from './test/fetch-mock.js';

process.env.DB_PATH = ':memory:';

const SAMPLE_NZB_URL = 'https://scenenzbs.example/getnzb/12345.nzb?apikey=SUPER_SECRET_KEY';
const SAMPLE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:newznab="http://www.newznab.com/DTD/2010/feeds/attributes/">
  <channel>
    <item>
      <title>Harry.Potter.2026.S01E01.German.DL.2160p.DV.HDR.WEB.H265-iSSEYMiYAKE</title>
      <link>${SAMPLE_NZB_URL}</link>
      <enclosure url="${SAMPLE_NZB_URL}" length="9232000000" type="application/x-nzb" />
      <newznab:attr name="size" value="9232000000" />
      <newznab:attr name="grabs" value="42" />
    </item>
    <item>
      <title>Missing URL Item</title>
      <link>ftp://invalid.example/test.nzb</link>
    </item>
  </channel>
</rss>`;

test('parseNewznab extracts items, registers MD5 nzbHash, and never exposes raw nzbUrl or apikey', () => {
  const rows = parseNewznab(SAMPLE_XML, 'Usenet|SceneNZBs');
  assert.equal(rows.length, 1);
  const [item] = rows;
  const expectedMd5 = crypto.createHash('md5').update(SAMPLE_NZB_URL).digest('hex');
  assert.equal(item.kind, 'usenet');
  assert.equal(item.nzbHash, expectedMd5);
  assert.equal(item.infoHash, expectedMd5);
  assert.equal(item.size, 9232000000);
  assert.equal(item.seeders, 42);
  assert.equal(item.source, 'Usenet|SceneNZBs');
  assert.equal(item.scope, 'user');
  assert.ok(!JSON.stringify(item).includes('SUPER_SECRET_KEY'));
  assert.deepEqual(getNzbEntry(expectedMd5), {
    url: SAMPLE_NZB_URL,
    title: 'Harry.Potter.2026.S01E01.German.DL.2160p.DV.HDR.WEB.H265-iSSEYMiYAKE',
  });
});

test('adminSaveIndexers encrypts keys at rest, masks on read, preserves masked values, and rejects invalid URLs', () => {
  const saved = adminSaveIndexers({
    newznab: [{ name: 'SceneNZBs', url: 'https://scenenzbs.example/api/', apiKey: 'nzb_secret_9876' }],
    torznab: [{ name: 'Prowlarr', url: 'http://prowlarr.local:9696/1/api', apiKey: 'pw_secret_4321' }],
  });
  assert.equal(saved.newznab.length, 1);
  assert.equal(saved.newznab[0].url, 'https://scenenzbs.example/api');
  assert.equal(saved.newznab[0].apiKeyMasked, '••••••••9876');
  assert.equal(saved.torznab[0].apiKeyMasked, '••••••••4321');

  const rawRow = getDb().settings.get('indexers');
  assert.ok(rawRow?.blob && !rawRow.blob.includes('nzb_secret_9876') && !rawRow.blob.includes('pw_secret_4321'));

  // Masked save preserves existing secret keys
  const kept = adminSaveIndexers({
    newznab: [{ name: 'SceneNZBs', url: 'https://scenenzbs.example/api', apiKey: '••••••••9876' }],
    torznab: [{ name: 'Prowlarr', url: 'http://prowlarr.local:9696/1/api', apiKey: '••••••••4321' }],
  });
  assert.equal(kept.newznab[0].hasApiKey, true);
  assert.equal(kept.newznab[0].apiKeyMasked, '••••••••9876');

  // Invalid URL rejected
  assert.throws(() => adminSaveIndexers({ newznab: [{ name: 'Bad', url: 'javascript:alert(1)', apiKey: 'x' }] }), /Invalid indexer URL/);

  // Clear both lists removes stored setting
  const cleared = adminSaveIndexers({ newznab: [], torznab: [] });
  assert.equal(cleared.newznab.length, 0);
  assert.equal(cleared.torznab.length, 0);
  assert.equal(getIndexersPublicStatus().newznab.length, 0);
});

test('torbox.checkUsenetCached and resolveUsenet handle cache check, create/poll/requestdl, and Pro plan 403', async (t) => {
  const nzbUrl = 'https://scenenzbs.example/getnzb/resolve.nzb?apikey=k1';
  const nzbHash = registerNzb(nzbUrl, 'Harry.Potter.2026.S01E01.German.DL.2160p.WEB.H265-TSCC');
  const mock = mockFetch([
    [/usenet\/checkcached/, () => ({
      success: true,
      data: [{ hash: nzbHash, files: [{ id: 5, name: 'Harry.Potter.2026.S01E01.German.DL.2160p.WEB.H265-TSCC.mkv', short_name: 'Harry.Potter.2026.S01E01.German.DL.2160p.WEB.H265-TSCC.mkv', size: 9232000000 }] }],
    })],
    [/usenet\/mylist\?bypass_cache=false/, () => ({ success: true, data: [] })],
    [/usenet\/createusenetdownload/, () => ({ success: true, data: { usenetdownload_id: 77 } })],
    [/usenet\/myitem\?id=77/, () => ({
      success: true,
      data: { id: 77, hash: nzbHash, download_finished: true, files: [{ id: 5, name: 'Harry.Potter.2026.S01E01.German.DL.2160p.WEB.H265-TSCC.mkv', short_name: 'Harry.Potter.2026.S01E01.German.DL.2160p.WEB.H265-TSCC.mkv', size: 9232000000 }] },
    })],
    [/usenet\/requestdl/, () => ({ success: true, data: 'https://cdn.tb-cdn.io/usenet/hp-e1.mkv' })],
  ]);
  t.after(() => mock.restore());

  const tb = getProvider('torbox', 'tb-usenet-test-1');
  const filesMap = new Map();
  const cached = await tb.checkUsenetCached([nzbHash], filesMap);
  assert.equal(cached.get(nzbHash), true);
  assert.equal(filesMap.get(nzbHash)?.[0]?.id, 5);

  const cdn = await tb.resolveUsenet(nzbHash, nzbUrl, { season: 1, episode: 1, disableUncached: true, title: 'Harry Potter' });
  assert.equal(cdn, 'https://cdn.tb-cdn.io/usenet/hp-e1.mkv');
  assert.match(mock.urls(/usenet\/requestdl/)[0], /usenet_id=77&file_id=5/);

  mock.restore();
  const planMock = mockFetch([
    [/usenet\/mylist/, () => ({ success: true, data: [] })],
    [/usenet\/createusenetdownload/, () => ({ success: false, error: 'PLAN_RESTRICTED_FEATURE', detail: 'Upgrade to Pro for Usenet downloads.' })],
  ]);
  t.after(() => planMock.restore());
  const nonPro = getProvider('torbox', 'tb-usenet-nonpro-2');
  await assert.rejects(
    nonPro.resolveUsenet(nzbHash, nzbUrl, { season: 1, episode: 1 }),
    (err) => err.status === 403 && /Pro/i.test(err.message),
  );
});

test('getStreams + /usenet route rank German Newznab #1 for TorBox, gate non-TorBox, enforce subscription, and redirect 302', async (t) => {
  quiet(t);
  const { app } = await import('./index.js');
  const { createStoredConfig } = await import('./config-store.js');
  const nzbUrl = 'https://scenenzbs.example/getnzb/hp-de.nzb?apikey=TOP_SECRET_NZB_KEY';
  const expectedMd5 = crypto.createHash('md5').update(nzbUrl).digest('hex');

  adminSaveIndexers({
    newznab: [{ name: 'SceneNZBs', url: 'https://scenenzbs.example/api', apiKey: 'TOP_SECRET_NZB_KEY' }],
  });
  const realFetch = globalThis.fetch;
  const xmlBody = `<?xml version="1.0"?><rss xmlns:newznab="http://www.newznab.com/DTD/2010/feeds/attributes/"><channel><item><title>Harry.Potter.2026.S01E01.German.DL.2160p.DV.HDR.WEB.H265-iSSEYMiYAKE</title><enclosure url="${nzbUrl}" length="9232000000" /><newznab:attr name="size" value="9232000000" /><newznab:attr name="grabs" value="15" /></item></channel></rss>`;
  const mock = mockFetch([
    [/v3-cinemeta\.strem\.io\/meta\/series\/tt9988776\.json/, () => ({ meta: { id: 'tt9988776', type: 'series', name: 'Harry Potter' } })],
    [/torrentio\.strem\.fun/, () => ({
      streams: [{ infoHash: hash('1'), title: 'Harry.Potter.S01E01.1080p.WEB-DL.mkv\n👤 50 💾 2 GB', behaviorHints: { filename: 'Harry.Potter.S01E01.1080p.WEB-DL.mkv' } }],
    })],
    [/api\.torbox\.app\/v1\/api\/torrents\/checkcached/, () => ({ data: [] })],
    [/api\.torbox\.app\/v1\/api\/usenet\/checkcached/, () => ({
      success: true,
      data: [{ hash: expectedMd5, files: [{ id: 9, name: 'Harry.Potter.2026.S01E01.German.DL.2160p.DV.HDR.WEB.H265-iSSEYMiYAKE.mkv', short_name: 'Harry.Potter.2026.S01E01.German.DL.2160p.DV.HDR.WEB.H265-iSSEYMiYAKE.mkv', size: 9232000000 }] }],
    })],
    [/api\.torbox\.app\/v1\/api\/usenet\/mylist/, () => ({
      success: true,
      data: [{ id: 88, hash: expectedMd5, download_finished: true, files: [{ id: 9, name: 'Harry.Potter.2026.S01E01.German.DL.2160p.DV.HDR.WEB.H265-iSSEYMiYAKE.mkv', short_name: 'Harry.Potter.2026.S01E01.German.DL.2160p.DV.HDR.WEB.H265-iSSEYMiYAKE.mkv', size: 9232000000 }] }],
    })],
    [/api\.torbox\.app\/v1\/api\/usenet\/requestdl/, () => ({ success: true, data: 'https://cdn.tb-cdn.io/usenet/german-hp.mkv' })],
  ]);
  const baseFetch = globalThis.fetch;
  let newznabCalls = 0;
  globalThis.fetch = async (input, init) => {
    const u = String(input);
    if (u.startsWith('http://127.0.0.1:')) return realFetch(input, init);
    if (/scenenzbs\.example\/api/.test(u)) {
      newznabCalls++;
      return new Response(xmlBody, { status: 200, headers: { 'content-type': 'application/xml' } });
    }
    return baseFetch(input, init);
  };
  const server = app.listen(0);
  const prevSubReq = process.env.SUBSCRIPTION_REQUIRED;
  t.after(() => {
    server.close();
    mock.restore();
    adminSaveIndexers({ newznab: [], torznab: [] });
    if (prevSubReq === undefined) delete process.env.SUBSCRIPTION_REQUIRED;
    else process.env.SUBSCRIPTION_REQUIRED = prevSubReq;
  });

  // TorBox user gets cached German NZB ranked #1 with /playback/ URL (no apikey leaked)
  const tbCfg = normalizeConfig({ provider: 'torbox', providerKey: 'tb-e2e-usenet-3', preferredLang: ['german'], langFirst: true });
  const streams = await getStreams({ type: 'series', id: 'tt9988776:1:1', cfg: tbCfg, baseUrl: 'https://addon.test', useDb: false });
  assert.ok(streams.length >= 1);
  assert.match(streams[0].name, /\[TB ⚡ NZB\]/);
  assert.match(streams[0].url, new RegExp(`/playback/[^/]+/${expectedMd5}/1/1`));
  assert.ok(!streams[0].url.includes('TOP_SECRET_NZB_KEY'));

  // P2P user never queries Newznab
  const beforeNzbCalls = newznabCalls;
  const p2pCfg = normalizeConfig({ provider: 'p2p', preferredLang: ['german'], langFirst: true });
  const p2pStreams = await getStreams({ type: 'series', id: 'tt9988776:1:1', cfg: p2pCfg, baseUrl: 'https://addon.test', useDb: false });
  assert.equal(newznabCalls, beforeNzbCalls);
  assert.ok(p2pStreams.every((s) => !/NZB/.test(s.name)));

  // /playback/ and /usenet/ routes enforce active subscription and redirect 302 for active owner
  const base = `http://127.0.0.1:${server.address().port}`;
  const email = `nzb_${Date.now()}@example.com`;
  const reg = registerUser(email, 'strongpass123');
  adminGrant({ email, plan: 'monthly', status: 'expired' });
  const { token } = createStoredConfig({ provider: 'torbox', providerKey: 'tb-e2e-usenet-3' }, { ownerUserId: reg.user.id });

  process.env.SUBSCRIPTION_REQUIRED = 'true';
  const blockedPlayback = await fetch(`${base}/playback/${token}/${expectedMd5}/1/1?id=tt9988776:1:1`, { redirect: 'manual' });
  assert.equal(blockedPlayback.status, 403);
  const blocked = await fetch(`${base}/usenet/${token}/${expectedMd5}/1/1?id=tt9988776:1:1`, { redirect: 'manual' });
  assert.equal(blocked.status, 403);

  adminGrant({ email, plan: 'yearly', status: 'active' });
  const okPlayback = await fetch(`${base}/playback/${token}/${expectedMd5}/1/1?id=tt9988776:1:1`, { redirect: 'manual' });
  assert.equal(okPlayback.status, 302);
  assert.equal(okPlayback.headers.get('location'), 'https://cdn.tb-cdn.io/usenet/german-hp.mkv');
  const ok = await fetch(`${base}/usenet/${token}/${expectedMd5}/1/1?id=tt9988776:1:1`, { redirect: 'manual' });
  assert.equal(ok.status, 302);
  assert.equal(ok.headers.get('location'), 'https://cdn.tb-cdn.io/usenet/german-hp.mkv');
});

test('torbox-search global mode fetches /usenet/imdb_id when usenetEnabled, registers under u.hash, and survives 403', async (t) => {
  const prevMode = process.env.TORBOX_SEARCH_MODE;
  process.env.TORBOX_SEARCH_MODE = 'global';
  const { default: torboxSearch, resetTorboxSearchState } = await import('./sources/torbox-search.js');
  resetTorboxSearchState();
  t.after(() => {
    resetTorboxSearchState();
    if (prevMode === undefined) delete process.env.TORBOX_SEARCH_MODE; else process.env.TORBOX_SEARCH_MODE = prevMode;
  });
  const nzbHash = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
  const nzbUrl = 'https://search-nzb.example/item.nzb?token=secret';
  let usenetStatus = 200;
  const mock = mockFetch([
    [/search-api\.torbox\.app\/torrents\/imdb_id:tt7766554/, () => ({
      success: true,
      data: { torrents: [{ hash: hash('b'), raw_title: 'Test.Show.S01E01.1080p', size: 1000, last_known_seeders: 5, cached: true }] },
    })],
    [/search-api\.torbox\.app\/usenet\/imdb_id:tt7766554/, () => {
      if (usenetStatus !== 200) return { status: usenetStatus, body: { success: false, detail: 'Forbidden' } };
      return {
        success: true,
        data: {
          nzbs: [
            { hash: nzbHash, raw_title: 'Test.Show.S01E01.German.DL.2160p.WEB.H265', size: 5000, nzb: nzbUrl, tracker: 'TBIdx', cached: true },
            { raw_title: 'Missing hash and url' },
          ],
        },
      };
    }],
  ]);
  t.after(() => mock.restore());

  const run = (key) => torboxSearch.tasks({
    type: 'series',
    imdbId: 'tt7766554',
    season: '1',
    episode: '1',
    user: { provider: 'torbox', key, usenetEnabled: true },
  })[0].run();

  const out = await run('tb-global-nzb-ok');
  assert.equal(out.length, 2);
  const usenetRow = out.find((r) => r.kind === 'usenet');
  assert.deepEqual(usenetRow, {
    kind: 'usenet',
    nzbHash,
    infoHash: nzbHash,
    title: 'Test.Show.S01E01.German.DL.2160p.WEB.H265',
    size: 5000,
    seeders: 0,
    source: 'TorBox|TBIdx',
    scope: 'user',
    tbCached: true,
  });
  assert.deepEqual(getNzbEntry(nzbHash), { url: nzbUrl, title: 'Test.Show.S01E01.German.DL.2160p.WEB.H265' });

  // 403 on /usenet/ still returns torrent results cleanly
  usenetStatus = 403;
  const fallbackOut = await run('tb-global-nzb-403');
  assert.equal(fallbackOut.length, 1);
  assert.equal(fallbackOut[0].infoHash, hash('b'));
});

test('torbox-search library-fallback returns both torrent and Usenet library items when usenetEnabled', async (t) => {
  const prevMode = process.env.TORBOX_SEARCH_MODE;
  process.env.TORBOX_SEARCH_MODE = 'global';
  const { default: torboxSearch, torboxSearchMode, resetTorboxSearchState } = await import('./sources/torbox-search.js');
  resetTorboxSearchState();
  t.after(() => {
    resetTorboxSearchState();
    if (prevMode === undefined) delete process.env.TORBOX_SEARCH_MODE; else process.env.TORBOX_SEARCH_MODE = prevMode;
  });
  const nzbHash = '0f1e2d3c4b5a69788796a5b4c3d2e1f0';
  const mock = mockFetch([
    [/search-api\.torbox\.app/, () => {
      throw new Error('fetch failed', { cause: { code: 'ENOTFOUND' } });
    }],
    [/^https:\/\/api\.torbox\.app\/v1\/api\/downloads\/search\?/, () => ({
      success: true,
      data: [
        { hash: hash('e'), name: 'Alpha.S01E01.1080p.WEB-DL', download_type: 'torrent', size: 2000 },
        { hash: nzbHash.toUpperCase(), name: 'Alpha.S01E01.German.DL.2160p.WEB.H265', download_type: 'usenet', size: 8000 },
        { hash: '11223344556677889900aabbccddeeff', name: 'Alpha.S01E02.German.DL.2160p', download_type: 'usenet', size: 8000 },
      ],
    })],
  ]);
  t.after(() => mock.restore());

  const out = await torboxSearch.tasks({
    type: 'series',
    name: 'Alpha',
    imdbId: 'tt5544332',
    season: 1,
    episode: 1,
    user: { provider: 'torbox', key: 'tb-lib-nzb-1', usenetEnabled: true },
  })[0].run();

  assert.equal(torboxSearchMode(), 'library-fallback');
  const libUrl = mock.urls(/downloads\/search/)[0];
  assert.deepEqual(new URL(libUrl).searchParams.getAll('type'), ['torrent', 'usenet']);
  assert.equal(out.length, 2);
  assert.deepEqual(out[1], {
    kind: 'usenet',
    nzbHash,
    infoHash: nzbHash,
    title: 'Alpha.S01E01.German.DL.2160p.WEB.H265',
    size: 8000,
    seeders: 0,
    source: 'TorBox Library',
    scope: 'user',
    tbCached: true,
  });
});

test('/usenet resolves owned TorBox Library item without nzbRegistry entry and returns 404 when absent', async (t) => {
  quiet(t);
  const { app } = await import('./index.js');
  const { createStoredConfig } = await import('./config-store.js');
  const ownedHash = 'deadbeef00112233445566778899aabb';
  const missingHash = 'feedface00112233445566778899ccdd';
  assert.equal(getNzbEntry(ownedHash), null);
  assert.equal(getNzbEntry(missingHash), null);

  const realFetch = globalThis.fetch;
  const mock = mockFetch([
    [/api\.torbox\.app\/v1\/api\/usenet\/mylist/, () => ({
      success: true,
      data: [{
        id: 123,
        hash: ownedHash,
        download_finished: true,
        files: [{ id: 7, name: 'Library.Movie.2026.German.1080p.mkv', short_name: 'Library.Movie.2026.German.1080p.mkv', size: 4200000000 }],
      }],
    })],
    [/api\.torbox\.app\/v1\/api\/usenet\/requestdl/, () => ({
      success: true,
      data: 'https://cdn.tb-cdn.io/usenet/library-movie.mkv',
    })],
  ]);
  const baseFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith('http://127.0.0.1:')) return realFetch(input, init);
    return baseFetch(input, init);
  };
  const server = app.listen(0);
  t.after(() => {
    server.close();
    mock.restore();
  });

  const base = `http://127.0.0.1:${server.address().port}`;
  const { token } = createStoredConfig({ provider: 'torbox', providerKey: 'tb-lib-resolve-test' });

  const ok = await fetch(`${base}/usenet/${token}/${ownedHash}`, { redirect: 'manual' });
  assert.equal(ok.status, 302);
  assert.equal(ok.headers.get('location'), 'https://cdn.tb-cdn.io/usenet/library-movie.mkv');

  const notFound = await fetch(`${base}/usenet/${token}/${missingHash}`, { redirect: 'manual' });
  assert.equal(notFound.status, 404);
  assert.match(await notFound.text(), /Usenet link expired/);
});

test('newznab season-level tvsearch surfaces multi-episode German NZB on episode 2 and excludes episode 3', async (t) => {
  const { default: newznab } = await import('./sources/newznab.js');
  const { mergeUsenet } = await import('./sources/index.js');
  adminSaveIndexers({
    newznab: [{ name: 'NzbNestTest', url: 'https://nzbnest-test.example/api', apiKey: 'nest_test_key' }],
  });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const u = new URL(String(input));
    if (u.hostname !== 'nzbnest-test.example') return realFetch(input, init);
    if (u.searchParams.get('ep') === '2') {
      return new Response(
        '<?xml version="1.0"?><rss xmlns:newznab="http://www.newznab.com/DTD/2010/feeds/attributes/"><channel></channel></rss>',
        { status: 200, headers: { 'content-type': 'application/xml' } },
      );
    }
    if (u.searchParams.get('season') === '1' && !u.searchParams.has('ep')) {
      return new Response(
        `<?xml version="1.0"?><rss xmlns:newznab="http://www.newznab.com/DTD/2010/feeds/attributes/"><channel>
          <item>
            <title>Show.S01E01 - E02.German.DL.1080p</title>
            <enclosure url="https://nzbnest-test.example/dl/pack12.nzb?apikey=nest_test_key" length="9500000000" />
            <newznab:attr name="size" value="9500000000" />
          </item>
          <item>
            <title>Show.S01E03.German.DL.1080p</title>
            <enclosure url="https://nzbnest-test.example/dl/ep3.nzb?apikey=nest_test_key" length="4500000000" />
            <newznab:attr name="size" value="4500000000" />
          </item>
        </channel></rss>`,
        { status: 200, headers: { 'content-type': 'application/xml' } },
      );
    }
    return new Response('<rss><channel></channel></rss>', { status: 200 });
  };
  t.after(() => {
    globalThis.fetch = realFetch;
    adminSaveIndexers({ newznab: [], torznab: [] });
  });

  const ctx = {
    type: 'series',
    imdbId: 'tt1122334',
    season: '1',
    episode: '2',
    name: 'Show',
    meta: { name: 'Show' },
    episodeQuery: 'Show S01E02',
    user: { usenetEnabled: true },
  };
  const [task] = newznab.tasks(ctx);
  const raw = await task.run();
  assert.equal(raw.length, 2);
  const merged = mergeUsenet(raw, ctx);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].title, 'Show.S01E01 - E02.German.DL.1080p');
});

test('getStreams returns altHash-cached [TB ⚡ NZB], hides uncached NZB when disableUncached is true, and shows uncached when false', async (t) => {
  quiet(t);
  const cachedTitle = 'Show.Keep.2026.S01E01.German.DL.2160p.WEB.H265-TSCC';
  const uncachedTitle = 'Show.Keep.2026.S01E01.German.DL.1080p.WEB.H265-MISS';
  const cachedUrl = 'https://nzb-keep.example/getnzb/de-cached.nzb?apikey=KEEP_KEY';
  const uncachedUrl = 'https://nzb-keep.example/getnzb/de-uncached.nzb?apikey=KEEP_KEY';
  const cachedMd5 = crypto.createHash('md5').update(cachedUrl).digest('hex');
  const uncachedMd5 = crypto.createHash('md5').update(uncachedUrl).digest('hex');
  const cachedTitleMd5 = crypto.createHash('md5').update(cachedTitle).digest('hex');
  adminSaveIndexers({
    newznab: [{ name: 'NzbKeep', url: 'https://nzb-keep.example/api', apiKey: 'KEEP_KEY' }],
  });
  const xmlBody = `<?xml version="1.0"?><rss xmlns:newznab="http://www.newznab.com/DTD/2010/feeds/attributes/"><channel>
    <item><title>${cachedTitle}</title><enclosure url="${cachedUrl}" length="8500000000" /><newznab:attr name="size" value="8500000000" /></item>
    <item><title>${uncachedTitle}</title><enclosure url="${uncachedUrl}" length="4500000000" /><newznab:attr name="size" value="4500000000" /></item>
  </channel></rss>`;
  let postedHashes = [];
  const mock = mockFetch([
    [/v3-cinemeta\.strem\.io\/meta\/series\/tt8877665\.json/, () => ({ meta: { id: 'tt8877665', type: 'series', name: 'Show Keep' } })],
    [/torrentio\.strem\.fun/, () => ({
      streams: [{ infoHash: hash('9'), title: 'Show.Keep.S01E01.1080p.WEB-DL.mkv\n👤 20 💾 2 GB', behaviorHints: { filename: 'Show.Keep.S01E01.1080p.WEB-DL.mkv' } }],
    })],
    [/api\.torbox\.app\/v1\/api\/torrents\/checkcached/, () => ({ data: [] })],
    [/api\.torbox\.app\/v1\/api\/usenet\/checkcached/, (_url, init) => {
      assert.equal(init.method, 'POST');
      const body = JSON.parse(init.body);
      postedHashes = body.hashes || [];
      if (postedHashes.includes(cachedTitleMd5)) {
        return {
          success: true,
          data: [{
            hash: cachedTitleMd5,
            files: [{ id: 11, name: `${cachedTitle}.mkv`, short_name: `${cachedTitle}.mkv`, size: 8500000000 }],
          }],
        };
      }
      return { success: true, data: [] };
    }],
  ]);
  const baseFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (/nzb-keep\.example\/api/.test(String(input))) {
      return new Response(xmlBody, { status: 200, headers: { 'content-type': 'application/xml' } });
    }
    return baseFetch(input, init);
  };
  t.after(() => {
    mock.restore();
    adminSaveIndexers({ newznab: [], torznab: [] });
  });

  const cachedOnlyCfg = normalizeConfig({
    provider: 'torbox',
    providerKey: 'tb-alt-hash-filter',
    disableUncached: true,
    preferredLang: ['german'],
    langFirst: true,
  });
  const cachedStreams = await getStreams({ type: 'series', id: 'tt8877665:1:1', cfg: cachedOnlyCfg, baseUrl: 'https://addon.test', useDb: false });
  assert.ok(postedHashes.includes(cachedTitleMd5));
  assert.equal(cachedStreams.length, 1);
  assert.match(cachedStreams[0].name, /\[TB ⚡ NZB\]/);
  assert.match(cachedStreams[0].url, new RegExp(`/playback/[^/]+/${cachedMd5}/1/1`));

  const allowUncachedCfg = normalizeConfig({
    provider: 'torbox',
    providerKey: 'tb-alt-hash-filter',
    disableUncached: false,
    preferredLang: ['german'],
    langFirst: true,
  });
  const allStreams = await getStreams({ type: 'series', id: 'tt8877665:1:1', cfg: allowUncachedCfg, baseUrl: 'https://addon.test', useDb: false });
  assert.ok(allStreams.some((s) => /\[TB ⚡ NZB\]/.test(s.name) && s.url.includes(`/playback/`) && s.url.includes(`/${cachedMd5}/`)));
  assert.ok(allStreams.some((s) => /\[TB NZB\]/.test(s.name) && s.url.includes(`/usenet/`) && s.url.includes(`/${uncachedMd5}/`)));
});

test('checkUsenetCached maps altHashes back to primary hash + filesMap, and resolveUsenet handles mylist title match, details fast path, and DOWNLOAD_NOT_CACHED', async (t) => {
  const { usenetAltHashes } = await import('./sources/newznab.js');
  const title1 = 'Alpha.Show.S01E01.German.1080p-GRP';
  const title2 = 'Beta.Show.S01E02.1080p-GRP';
  const url1 = 'https://idx.example/dl/1.nzb?apikey=sec';
  const url2 = 'https://idx.example/dl/2.nzb?apikey=sec';
  const h1 = registerNzb(url1, title1);
  const h2 = registerNzb(url2, title2);
  const alt1 = usenetAltHashes(url1, title1, h1);
  const alt2 = usenetAltHashes(url2, title2, h2);
  const title1Md5 = crypto.createHash('md5').update(title1).digest('hex');
  const normUrl2Md5 = crypto.createHash('md5').update('https://idx.example/dl/2.nzb').digest('hex');
  assert.ok(!alt2.includes(crypto.createHash('md5').update(title2.replace(/\./g, ' ')).digest('hex')));
  assert.ok(!alt2.includes(crypto.createHash('md5').update(title2.toLowerCase()).digest('hex')));

  let myitemCalls = 0;
  let detailsSent = null;
  const mock = mockFetch([
    [/usenet\/checkcached/, (_url, init) => {
      const { hashes } = JSON.parse(init.body);
      const data = [];
      if (hashes.includes(title1Md5)) {
        data.push({ hash: title1Md5, files: [{ id: 1, short_name: `${title1}.mkv`, name: `${title1}.mkv`, size: 2000 }] });
      }
      if (hashes.includes(normUrl2Md5)) {
        data.push({ hash: normUrl2Md5, files: [{ id: 2, short_name: `${title2}.mkv`, name: `${title2}.mkv`, size: 3000 }] });
      }
      return { success: true, data };
    }],
    [/usenet\/mylist\?bypass_cache=false/, () => ({
      success: true,
      data: [{
        id: 201,
        hash: 'cccccccccccccccccccccccccccccccc',
        name: title1,
        download_finished: true,
        files: [{ id: 1, short_name: `${title1}.mkv`, name: `${title1}.mkv`, size: 2000 }],
      }],
    })],
    [/usenet\/createusenetdownload/, (_url, init) => {
      detailsSent = init.body.get('details');
      return {
        success: true,
        data: {
          usenetdownload_id: 202,
          details: {
            id: 202,
            hash: normUrl2Md5,
            download_finished: true,
            files: [{ id: 2, short_name: `${title2}.mkv`, name: `${title2}.mkv`, size: 3000 }],
          },
        },
      };
    }],
    [/usenet\/myitem/, () => {
      myitemCalls++;
      return { status: 404, body: { success: false } };
    }],
    [/usenet\/requestdl/, (u) => ({
      success: true,
      data: u.includes('usenet_id=201') ? 'https://cdn.tb-cdn.io/usenet/alpha.mkv' : 'https://cdn.tb-cdn.io/usenet/beta.mkv',
    })],
  ]);
  t.after(() => mock.restore());

  const tb = getProvider('torbox', 'tb-althash-unit');
  const filesMap = new Map();
  const altMap = new Map([[h1, alt1], [h2, alt2]]);
  const res = await tb.checkUsenetCached([h1, h2], filesMap, altMap);
  assert.equal(res.get(h1), true);
  assert.equal(res.get(h2), true);
  assert.equal(filesMap.get(h1)?.[0]?.id, 1);
  assert.equal(filesMap.get(h2)?.[0]?.id, 2);

  // Matches mylist by title
  const cdn1 = await tb.resolveUsenet(h1, url1, { season: 1, episode: 1, title: title1 });
  assert.equal(cdn1, 'https://cdn.tb-cdn.io/usenet/alpha.mkv');

  // Uses created.data.details without polling myitem
  const cdn2 = await tb.resolveUsenet(h2, url2, { season: 1, episode: 2, title: title2 });
  assert.equal(detailsSent, 'true');
  assert.equal(myitemCalls, 0);
  assert.equal(cdn2, 'https://cdn.tb-cdn.io/usenet/beta.mkv');

  // DOWNLOAD_NOT_CACHED (HTTP 404) throws NotReadyError instead of raw 404
  mock.restore();
  const missUrl = 'https://idx.example/dl/miss.nzb?apikey=sec';
  const missHash = registerNzb(missUrl, 'Miss.Show.S01E01.1080p');
  const missMock = mockFetch([
    [/usenet\/mylist/, () => ({ success: true, data: [] })],
    [/usenet\/createusenetdownload/, () => reply(404, {
      success: false,
      error: 'DOWNLOAD_NOT_CACHED',
      detail: 'Usenet download not found in cache.',
    })],
  ]);
  t.after(() => missMock.restore());
  const tbMiss = getProvider('torbox', 'tb-not-cached-404');
  await assert.rejects(
    tbMiss.resolveUsenet(missHash, missUrl, { season: 1, episode: 1, cachedOnly: true, title: 'Miss.Show.S01E01.1080p' }),
    (err) => err.code === 'NOT_READY' && /cache expired/i.test(err.message),
  );
});

test('torbox.resolveUsenet sends add_only_if_cached=false when disableUncached is true and item is not cached', async (t) => {
  const nzbUrl = 'https://nzb-add.example/getnzb/item.nzb?apikey=k';
  const nzbHash = registerNzb(nzbUrl, 'Add.Test.S01E01.German.1080p');
  let addOnlyFlag = null;
  const mock = mockFetch([
    [/usenet\/mylist\?bypass_cache=false/, () => ({ success: true, data: [] })],
    [/usenet\/createusenetdownload/, (_url, init) => {
      addOnlyFlag = init.body.get('add_only_if_cached');
      return { success: true, data: { usenetdownload_id: 99 } };
    }],
    [/usenet\/myitem\?id=99/, () => ({
      success: true,
      data: {
        id: 99,
        hash: nzbHash,
        download_finished: true,
        files: [{ id: 3, name: 'Add.Test.S01E01.German.1080p.mkv', short_name: 'Add.Test.S01E01.German.1080p.mkv', size: 4000000000 }],
      },
    })],
    [/usenet\/requestdl/, () => ({ success: true, data: 'https://cdn.tb-cdn.io/usenet/add-test.mkv' })],
  ]);
  t.after(() => mock.restore());

  const tb = getProvider('torbox', 'tb-resolve-uncached-flag');
  const cdn = await tb.resolveUsenet(nzbHash, nzbUrl, { season: 1, episode: 1, disableUncached: true, title: 'Add Test' });
  assert.equal(addOnlyFlag, 'false');
  assert.equal(cdn, 'https://cdn.tb-cdn.io/usenet/add-test.mkv');
});

test('IMDb-matched German-localized NZB passes mergeUsenet, enrich, and /usenet route while wrong episode is rejected', async (t) => {
  quiet(t);
  const { default: newznab } = await import('./sources/newznab.js');
  const { mergeUsenet } = await import('./sources/index.js');
  const { enrich } = await import('./pipeline/enrich.js');
  const { fileMatchesContent } = await import('./content-match.js');
  const { app } = await import('./index.js');
  const { createStoredConfig } = await import('./config-store.js');

  const nzbUrl = 'https://dexter-de.example/dl/s01e01.nzb?apikey=dex_key';
  const expectedMd5 = crypto.createHash('md5').update(nzbUrl).digest('hex');
  adminSaveIndexers({
    newznab: [{ name: 'DexterIdx', url: 'https://dexter-de.example/api', apiKey: 'dex_key' }],
  });

  const realFetch = globalThis.fetch;
  const mock = mockFetch([
    [/v3-cinemeta\.strem\.io\/meta\/series\/tt33043892\.json/, () => ({ meta: { id: 'tt33043892', type: 'series', name: 'Dexter: Resurrection' } })],
    [/api\.torbox\.app\/v1\/api\/usenet\/mylist/, () => ({
      success: true,
      data: [{
        id: 505,
        hash: expectedMd5,
        download_finished: true,
        files: [{ id: 12, name: 'Dexter.Wiedererwachen.S01E01.German.DL.2160p.DV.HDR.WEB.H265-iSSEYMiYAKE.mkv', short_name: 'Dexter.Wiedererwachen.S01E01.German.DL.2160p.DV.HDR.WEB.H265-iSSEYMiYAKE.mkv', size: 12000000000 }],
      }],
    })],
    [/api\.torbox\.app\/v1\/api\/usenet\/requestdl/, () => ({
      success: true,
      data: 'https://cdn.tb-cdn.io/usenet/dexter-de.mkv',
    })],
  ]);
  const baseFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const u = String(input);
    if (u.startsWith('http://127.0.0.1:')) return realFetch(input, init);
    if (/dexter-de\.example\/api/.test(u)) {
      return new Response(
        `<?xml version="1.0"?><rss xmlns:newznab="http://www.newznab.com/DTD/2010/feeds/attributes/"><channel>
          <item>
            <title>Dexter.Wiedererwachen.S01E01.German.DL.2160p.DV.HDR.WEB.H265-iSSEYMiYAKE</title>
            <enclosure url="${nzbUrl}" length="12000000000" />
            <newznab:attr name="size" value="12000000000" />
          </item>
          <item>
            <title>Dexter.Wiedererwachen.S01E02.German.DL.2160p.DV.HDR.WEB.H265-iSSEYMiYAKE</title>
            <enclosure url="https://dexter-de.example/dl/s01e02.nzb?apikey=dex_key" length="12000000000" />
            <newznab:attr name="size" value="12000000000" />
          </item>
        </channel></rss>`,
        { status: 200, headers: { 'content-type': 'application/xml' } },
      );
    }
    return baseFetch(input, init);
  };
  const server = app.listen(0);
  t.after(() => {
    server.close();
    mock.restore();
    adminSaveIndexers({ newznab: [], torznab: [] });
  });

  const ctx = {
    type: 'series',
    imdbId: 'tt33043892',
    season: '1',
    episode: '1',
    name: 'Dexter: Resurrection',
    meta: { name: 'Dexter: Resurrection' },
    episodeQuery: 'Dexter: Resurrection S01E01',
    user: { usenetEnabled: true },
  };
  const [task] = newznab.tasks(ctx);
  const raw = await task.run();
  const merged = mergeUsenet(raw, ctx);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].nzbHash, expectedMd5);
  assert.equal(merged[0].byImdb, true);
  assert.deepEqual(getNzbEntry(expectedMd5), {
    url: nzbUrl,
    title: 'Dexter.Wiedererwachen.S01E01.German.DL.2160p.DV.HDR.WEB.H265-iSSEYMiYAKE',
    byImdb: true,
  });

  const filesMap = new Map([[expectedMd5, [{ id: 12, name: 'Dexter.Wiedererwachen.S01E01.German.DL.2160p.DV.HDR.WEB.H265-iSSEYMiYAKE.mkv', size: 12000000000 }]]]);
  const enriched = enrich(merged, {
    season: 1,
    episode: 1,
    filesMap,
    matchContent: (f) => fileMatchesContent(f, { name: 'Dexter: Resurrection' }, 'series'),
  });
  assert.equal(enriched.length, 1);

  const base = `http://127.0.0.1:${server.address().port}`;
  const { token } = createStoredConfig({ provider: 'torbox', providerKey: 'tb-dexter-de-test' });
  const resp = await fetch(`${base}/usenet/${token}/${expectedMd5}/1/1?id=tt33043892:1:1`, { redirect: 'manual' });
  assert.equal(resp.status, 302);
  assert.equal(resp.headers.get('location'), 'https://cdn.tb-cdn.io/usenet/dexter-de.mkv');
});




