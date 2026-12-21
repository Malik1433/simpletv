// Run with node ops/benchmark-search.mjs. Synthetic latency only, no API credentials or network.
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { mockFetch } from '../server/test/fetch-mock.js';
import { normalizeConfig } from '../server/config.js';
import { getStreams } from '../server/addon.js';

process.env.DB_PATH = ':memory:';
const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'synthetic-bench', disableUncached: true, preferredLang: ['german'] });
const rows = Array.from({ length: 6 }, (_, i) => ({
  infoHash: String(i + 1).repeat(40),
  title: 'Fixture.2024.' + (i % 2 ? '1080p' : '2160p') + '.German.WEB-DL.Group' + i + '.mkv',
}));
const mock = mockFetch([
  [/cinemeta/, async () => { await wait(80); return { meta: { name: 'Fixture', year: 2024 } }; }],
  [/torrentio/, async () => { await wait(250); return { streams: rows }; }],
  [/zilean/, async () => { await wait(2900); return []; }],
  [/search-api/, async () => { await wait(2400); return { success: true, data: { torrents: [] } }; }],
  [/checkcached/, async () => {
    await wait(120);
    return { data: rows.map(r => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: 1000000000 }] })) };
  }],
  [/list_movies/, () => ({ status: 'ok', data: { movies: [] } })],
]);
async function request(i) {
  const started = performance.now();
  const list = await getStreams({ type: 'movie', id: 'tt765400' + i, cfg, baseUrl: 'https://test.invalid' });
  assert.deepEqual(list.map(s => s.behaviorHints.filename).sort(), rows.map(r => r.title).sort());
  return Math.round(performance.now() - started);
}
const warn = console.warn;
try {
  console.warn = () => {}; // Other mock endpoints intentionally return 404.
  for (const stage of ['cold', 'warm']) {
    const ms = (await Promise.all([0, 1, 2, 3, 4].map(request))).sort((a,b) => a - b);
    console.log({ stage, ms, medianMs: ms[2], linksPerRequest: rows.length });
    await wait(1800); // Allow the public mock to finish and write the snapshot.
  }
} finally {
  console.warn = warn;
  mock.restore();
}
