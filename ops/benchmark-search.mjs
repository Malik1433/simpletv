// Run with node ops/benchmark-search.mjs. Synthetic latency only, no API credentials or network.
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { mockFetch } from '../server/test/fetch-mock.js';
import { normalizeConfig } from '../server/config.js';
import { getDb } from '../server/db.js';
import { getStreams } from '../server/addon.js';

process.env.DB_PATH = ':memory:';
const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'synthetic-bench', disableUncached: true, preferredLang: ['german'] });
const ids = Array.from({ length: 20 }, (_, i) => 'tt76540' + String(i).padStart(2, '0'));
const fixtures = new Map(ids.map((id, i) => [id, Array.from({ length: 6 }, (_, j) => ({
  infoHash: (6 * i + j + 1).toString(16).padStart(40, '0'),
  title: 'Fixture.2024.' + (j % 2 || i % 2 ? '1080p' : '2160p') + '.German.WEB-DL.Group' + j + '.mkv',
}))]));
const byHash = new Map([...fixtures.values()].flat().map(r => [r.infoHash, r]));
const mock = mockFetch([
  [/cinemeta/, async () => { await wait(80); return { meta: { name: 'Fixture', year: 2024 } }; }],
  [/torrentio/, async url => { await wait(250); return { streams: fixtures.get(url.match(/tt[0-9]+/)[0]) }; }],
  [/zilean/, async () => { await wait(2900); return []; }],
  [/search-api/, async url => { await wait(Number(url.match(/tt([0-9]+)/)[1]) % 2 ? 150 : 2400); return { success: true, data: { torrents: [] } }; }],
  [/checkcached/, async url => {
    const rows = new URL(url).searchParams.get('hash').split(',').map(h => byHash.get(h));
    await wait(120);
    return { data: rows.map(r => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: 1000000000 }] })) };
  }],
  [/list_movies/, () => ({ status: 'ok', data: { movies: [] } })],
]);
async function request(id) {
  const rows = fixtures.get(id);
  const started = performance.now();
  const list = await getStreams({ type: 'movie', id, cfg, baseUrl: 'https://test.invalid' });
  assert.deepEqual(list.map(s => s.behaviorHints.filename).sort(), rows.map(r => r.title).sort());
  return Math.round(performance.now() - started);
}
const warn = console.warn;
try {
  console.warn = () => {}; // Other mock endpoints intentionally return 404.
  const stages = { cold: [], warm: [] };
  for (let i = 0; i < ids.length; i += 5) {
    const wave = ids.slice(i, i + 5);
    stages.cold.push(...await Promise.all(wave.map(request)));
    await wait(1900);
    for (const id of wave) assert.equal(getDb().scrapes.get(id)?.found, 6);
    stages.warm.push(...await Promise.all(wave.map(request)));
  }
  for (const [stage, ms] of Object.entries(stages)) {
    ms.sort((a,b) => a - b);
    const p95 = ms[Math.ceil(0.95 * ms.length) - 1];
    const budget = stage === 'cold' ? 5000 : 2000;
    console.log({ stage, count: ms.length, medianMs: (ms[9] + ms[10]) / 2, p95, budget, max: ms.at(-1), linksPerRequest: 6 });
    assert.ok(p95 <= budget, stage + ' p95 exceeded budget');
  }
} finally {
  console.warn = warn;
  mock.restore();
}
