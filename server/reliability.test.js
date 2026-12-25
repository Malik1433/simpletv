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

test('createHostGuard serializes concurrency, backs off exponentially on 429, and resets on recovery', async () => {
  const { createHostGuard } = await import('./sources/util.js');
  let now = 1_000_000;
  let running = 0;
  let peak = 0;
  const guard = createHostGuard('test-guard', {
    maxConcurrent: 1,
    minGapMs: 0,
    baseCooldownMs: 10_000,
    maxCooldownMs: 40_000,
    now: () => now,
  });

  await Promise.all([1, 2, 3].map(() => guard.run(async () => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 10));
    running--;
  })));
  assert.equal(peak, 1);

  // First 429 with Retry-After=25s overrides 10s base cooldown.
  let calls = 0;
  await assert.rejects(guard.run(async () => {
    calls++;
    const e = new Error('rate limited');
    e.status = 429;
    e.retryAfterMs = 25_000;
    throw e;
  }));
  assert.equal(guard.state().strikes, 1);
  assert.equal(guard.state().cooldownSec, 25);

  // Queued/subsequent calls during cooldown fail fast without invoking fn.
  await assert.rejects(guard.run(async () => { calls++; }), (e) => e.code === 'SEARCH_COOLDOWN');
  assert.equal(calls, 1);

  // Bypass runs even while cooling down.
  assert.equal(await guard.run(async () => 'cached', { bypass: true }), 'cached');

  // After cooldown expires, a second 429 doubles the backoff (20s), then success resets strikes.
  now += 25_001;
  await assert.rejects(guard.run(async () => {
    const e = new Error('rate limited again');
    e.status = 429;
    throw e;
  }));
  assert.equal(guard.state().strikes, 2);
  assert.equal(guard.state().cooldownSec, 20);

  now += 20_001;
  assert.equal(await guard.run(async () => 'recovered'), 'recovered');
  assert.equal(guard.state().strikes, 0);
  assert.equal(guard.state().cooldownSec, 0);
});

test('fetchJson parses Retry-After header onto errors and hasCached detects cached GET URLs', async () => {
  const { fetchJson, hasCached } = await import('./http.js');
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('limited')) {
      return new Response('slow down', { status: 429, headers: { 'retry-after': '42' } });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    await assert.rejects(fetchJson('https://host.test/limited'), (e) => e.status === 429 && e.retryAfterMs === 42_000);
    const okUrl = 'https://host.test/ok-' + Date.now();
    assert.equal(hasCached(okUrl), false);
    assert.deepEqual(await fetchJson(okUrl, { ttl: 5000 }), { ok: true });
    assert.equal(hasCached(okUrl), true);
  } finally {
    globalThis.fetch = original;
  }
});

test('refreshOnce respects pauseMs between stale titles', async (t) => {
  const { refreshOnce } = await import('./refresher.js');
  const { openDb } = await import('./db.js');
  const mock = mockFetch([[/cinemeta/, () => ({ meta: { name: 'Show', year: '2024' } })]]);
  t.after(() => mock.restore());
  const db = openDb(':memory:');
  t.after(() => db.close());
  const old = Date.now() - 8 * 3600_000;
  db.scrapes.record('tt9300001', 0, old);
  db.scrapes.record('tt9300002', 0, old);
  const src = { id: 'p', tasks: () => [{ label: 'p', run: async () => [{ infoHash: hash('1'), title: 'Show 2024 1080p', size: 1, seeders: 1, source: 'P' }] }] };
  const started = Date.now();
  const done = await refreshOnce(db, { sources: [src], pauseMs: 60 });
  assert.equal(done, 2);
  assert.ok(Date.now() - started >= 50, 'waited between titles');
});
