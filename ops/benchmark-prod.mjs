// Production-representative synthetic benchmark for SimpleTV.
// Strictly mocks EVERY active public source host and BOTH TorBox endpoint modes:
//   - library mode: https://api.torbox.app/v1/api/downloads/search
//   - global mode:  https://search-api.torbox.app/...
// Any unexpected or unmocked URL is recorded as a FAILURE (no silent 404 pass-through).
// Uses N = 20 measurements per latency stage (cold, warm, stale) across 3 independent runs.
// Computes ALL completeness metrics dynamically from stable IDs (infoHash / nzbHash in stream URLs).
//
// Usage:
//   node ops/benchmark-prod.mjs
//   node ops/benchmark-prod.mjs --report-only
//   node ops/benchmark-prod.mjs --worker <mode> <runIdx>

import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

const SELF = fileURLToPath(import.meta.url);
const RUNS = 3;
const SAMPLE_SIZE = 20;

const MODES = [
  'library_newznab_off',
  'library_newznab_on',
  'global_newznab_off',
  'global_newznab_on',
];

function pct(arr, p) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
}

function summarize(arr) {
  if (!arr.length) return { count: 0, medianMs: null, p95Ms: null, maxMs: null, statisticallyMeaningfulP95: false };
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const medianMs = s.length % 2 ? s[mid] : Math.round(((s[mid - 1] + s[mid]) / 2) * 10) / 10;
  return {
    count: s.length,
    medianMs,
    p95Ms: pct(s, 95),
    maxMs: s.at(-1),
    statisticallyMeaningfulP95: s.length >= 20,
  };
}

function md5(str) {
  return crypto.createHash('md5').update(str).digest('hex');
}

function makeHash(n) {
  return n.toString(16).padStart(40, '0');
}

function stableIdsOf(streams) {
  return [...new Set(streams.map((s) => {
    const m = /\/(?:playback|resolve)\/[^/]+\/([a-f0-9]{32,40})(?:\/|\?|$)/i.exec(s.url || '');
    return m ? m[1].toLowerCase() : null;
  }).filter(Boolean))].sort();
}

function matchPct(actualIds, expectedIds) {
  if (!expectedIds.length) return 100;
  const set = new Set(actualIds);
  return Math.round((expectedIds.filter((e) => set.has(e)).length / expectedIds.length) * 1000) / 10;
}

function jsonResp(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function xmlResp(xml, status = 200) {
  return new Response(xml, { status, headers: { 'content-type': 'application/xml' } });
}

function nzbXml(items) {
  const body = items.map((it) => `
    <item>
      <title>${it.title}</title>
      <enclosure url="${it.url}" length="${it.size}" type="application/x-nzb" />
      <newznab:attr name="size" value="${it.size}" />
      <newznab:attr name="grabs" value="${it.grabs || 10}" />
    </item>`).join('');
  return `<?xml version="1.0"?><rss version="2.0" xmlns:newznab="http://www.newznab.com/DTD/2010/feeds/attributes/"><channel>${body}</channel></rss>`;
}

function emptyRss() {
  return '<?xml version="1.0"?><rss version="2.0"><channel></channel></rss>';
}

function filterUsenetCheck(init, entries) {
  let reqHashes = null;
  try {
    const parsed = init?.body ? JSON.parse(init.body) : null;
    if (Array.isArray(parsed?.hashes)) reqHashes = new Set(parsed.hashes.map((x) => String(x).toLowerCase()));
  } catch { /* ignore */ }
  const rows = reqHashes ? entries.filter((e) => reqHashes.has(e.hash.toLowerCase())) : entries;
  return jsonResp({
    success: true,
    data: rows.map((n) => ({ hash: n.hash, files: [{ id: 1, name: n.title, size: n.size }] })),
  });
}

async function runWorker(mode, runIdx) {
  const isGlobal = mode.startsWith('global_');
  const useNzb = mode.endsWith('_on');
  process.env.DB_PATH = ':memory:';
  process.env.NODE_ENV = 'test';
  if (isGlobal) process.env.TORBOX_SEARCH_MODE = 'global';
  else delete process.env.TORBOX_SEARCH_MODE;
  delete process.env.TORBOX_SEARCH_API_BASE;

  const origWarn = console.warn;
  const origErr = console.error;
  console.warn = () => {};
  console.error = () => {};

  const { normalizeConfig } = await import('../server/config.js');
  const { getDb } = await import('../server/db.js');
  const { getStreams } = await import('../server/addon.js');
  const { adminSaveIndexers } = await import('../server/billing.js');
  const { resetHostGuards } = await import('../server/sources/util.js');
  const tbMod = await import('../server/sources/torbox-search.js');
  const idxMod = await import('../server/sources/index.js');
  const nzbMod = await import('../server/sources/newznab.js');

  const origFetch = globalThis.fetch;
  const db = getDb();
  const baseUrl = 'https://bench.invalid';
  const unexpectedUrls = [];
  const endpointHits = { library: 0, global: 0, newznab: 0 };

  try {
    resetHostGuards();
    tbMod.resetTorboxSearchState();
    nzbMod.clearNewznabCache();
    idxMod.clearPrivateUsenetCache();
    idxMod.clearPrivateLibraryCache();
    adminSaveIndexers(useNzb
      ? { newznab: [{ name: 'ProdBenchNZB', url: 'https://nzb-mock.invalid/api', apiKey: 'syn-key' }] }
      : { newznab: [], torznab: [] });

    const coldIds = Array.from({ length: SAMPLE_SIZE }, (_, i) => `tt710${runIdx}${String(i).padStart(2, '0')}`);
    const staleIds = Array.from({ length: SAMPLE_SIZE }, (_, i) => `tt720${runIdx}${String(i).padStart(2, '0')}`);
    const allIds = [...coldIds, ...staleIds];
    const fixtures = new Map();
    const byHash = new Map();
    const nzbById = new Map();

    allIds.forEach((id, i) => {
      const rows = Array.from({ length: 6 }, (_, j) => {
        const infoHash = makeHash(runIdx * 10000 + i * 10 + j + 1);
        const row = {
          infoHash,
          title: `ProdBench.${id.slice(-2)}.2024.${j % 2 || i % 2 ? '1080p' : '2160p'}.German.WEB-DL.G${j}.mkv`,
          size: 1_000_000_000,
          seeders: 10 + j,
          source: 'Torrentio',
        };
        byHash.set(infoHash, row);
        return row;
      });
      fixtures.set(id, rows);
      const url = `https://nzb-mock.invalid/get?id=${id}&apikey=syn-key`;
      nzbById.set(id, {
        url,
        hash: md5(url),
        title: `ProdBench.${id.slice(-2)}.2024.2160p.German.NZB.Mock${id}.mkv`,
        size: 2_000_000_000,
      });
      if (id.startsWith('tt720')) {
        db.titles.put(`movie:${id}`, { name: `ProdBench ${id.slice(-2)}`, year: 2024 });
        db.torrents.saveForStremId(id, rows);
        db.scrapes.record(id, rows.length, Date.now() - 2 * 3600_000);
      }
    });
    const allNzbs = [...nzbById.values()];

    const tbDelay = (u) => {
      const m = u.match(/tt(\d+)/);
      if (m) return Number(m[1]) % 2 ? 150 : 2400;
      const q = new URL(u).searchParams.get('query') || '';
      const num = Number((q.match(/(\d+)/) || [0, 0])[1]);
      return num % 2 ? 150 : 2400;
    };

    globalThis.fetch = async (input, init = {}) => {
      const u = String(input);
      const parsed = new URL(u);
      const host = parsed.hostname;
      const path = parsed.pathname;

      if (host === 'v3-cinemeta.strem.io') {
        const id = path.match(/tt\d+/)?.[0] || 'tt0000000';
        await wait(60);
        return jsonResp({ meta: { name: `ProdBench ${id.slice(-2)}`, year: 2024 } });
      }
      if (host === 'torrentio.strem.fun') {
        const id = path.match(/tt\d+/)?.[0];
        await wait(220);
        return jsonResp({ streams: fixtures.get(id) || [] });
      }
      if (host === 'zileanfortheweebs.midnightignite.me') {
        await wait(2600);
        return jsonResp([]);
      }
      if (host === 'api.torbox.app' && path === '/v1/api/downloads/search') {
        endpointHits.library++;
        if (isGlobal) {
          unexpectedUrls.push(u);
          return jsonResp({ error: 'unexpected library call in global mode' }, 500);
        }
        await wait(tbDelay(u));
        return jsonResp({ success: true, data: [] });
      }
      if (host === 'search-api.torbox.app') {
        endpointHits.global++;
        if (!isGlobal) {
          unexpectedUrls.push(u);
          return jsonResp({ error: 'unexpected global search call in library mode' }, 500);
        }
        await wait(tbDelay(u));
        return jsonResp({ success: true, data: path.includes('/usenet/') ? { nzbs: [] } : { torrents: [] } });
      }
      if (host === 'api.torbox.app' && path === '/v1/api/torrents/checkcached') {
        const rows = (parsed.searchParams.get('hash') || '').split(',').map((h) => byHash.get(h)).filter(Boolean);
        await wait(100);
        return jsonResp({ data: rows.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
      }
      if (host === 'api.torbox.app' && path === '/v1/api/usenet/checkcached') {
        await wait(40);
        return filterUsenetCheck(init, allNzbs);
      }
      if (host === 'nzb-mock.invalid' && path === '/api') {
        endpointHits.newznab++;
        if (!useNzb) {
          unexpectedUrls.push(u);
          return xmlResp(emptyRss(), 500);
        }
        const digits = parsed.searchParams.get('imdbid');
        const item = nzbById.get(`tt${digits}`);
        await wait(10);
        return xmlResp(nzbXml(item ? [item] : []));
      }
      // Explicitly mocked empty public sources (strict allowlist — no catch-all 404).
      if (['movies-api.accel.li', 'yts.lt', 'yts.mx'].includes(host)) return jsonResp({ status: 'ok', data: { movies: [] } });
      if (host === 'eztvx.to') return jsonResp({ torrents: [] });
      if (host === 'apibay.org') return jsonResp([]);
      if (host === 'solidtorrents.to') return jsonResp({ results: [] });
      if (host === 'api.knaben.org') return jsonResp({ hits: [] });
      if (host === 'torrents-csv.com') return jsonResp({ torrents: [] });
      if (host === 'stremthru.13377001.xyz') return jsonResp({ streams: [] });
      if (host === 'comet.elfhosted.com') return jsonResp({ streams: [] });
      if (host === 'torrentsdb.com') return jsonResp({ streams: [] });
      if (host === 'addon.peerflix.mov') return jsonResp({ streams: [] });
      if (host === 'nyaa.si') return xmlResp(emptyRss());
      if (host === 'therarbg.to') return jsonResp({ results: [] });
      if (host === 'www.torrentdownloads.pro') return xmlResp(emptyRss());
      if (host === 'www.limetorrents.fun') return xmlResp(emptyRss());
      if (host === 'bitsearch.eu') return new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } });
      if (['v3.sg.media-imdb.com', 'api.tvmaze.com', 'query.wikidata.org'].includes(host)) return jsonResp({});

      unexpectedUrls.push(u);
      return jsonResp({ error: `unexpected unmocked url: ${u}` }, 500);
    };

    const cfg = normalizeConfig({
      provider: 'torbox',
      providerKey: `syn-prod-bench-${mode}-${runIdx}`,
      disableUncached: true,
      preferredLang: ['german'],
    });
    const expectedIdsFor = (id) => {
      const ids = fixtures.get(id).map((r) => r.infoHash);
      if (useNzb) ids.push(nzbById.get(id).hash);
      return ids.sort();
    };

    const coldMs = [];
    const warmMs = [];
    const staleMs = [];
    const coldPct = [];
    const warmPct = [];
    const stalePct = [];
    const uniqueCounts = [];

    for (let i = 0; i < coldIds.length; i += 5) {
      const wave = coldIds.slice(i, i + 5);
      const cRes = await Promise.all(wave.map(async (id) => {
        const t0 = performance.now();
        const list = await getStreams({ type: 'movie', id, cfg, baseUrl });
        return { id, ms: Math.round(performance.now() - t0), list };
      }));
      for (const r of cRes) {
        coldMs.push(r.ms);
        coldPct.push(matchPct(stableIdsOf(r.list), expectedIdsFor(r.id)));
      }
      const waveDeadline = Date.now() + 12_000;
      while (Date.now() < waveDeadline && !wave.every((id) => db.scrapes.get(id)?.found === 6)) {
        await wait(50);
      }
      const missingWave = wave.filter((id) => db.scrapes.get(id)?.found !== 6);
      if (missingWave.length) {
        throw new Error(`cold wave DB snapshot incomplete: ${missingWave.join(',')}`);
      }
      const wRes = await Promise.all(wave.map(async (id) => {
        const t0 = performance.now();
        const list = await getStreams({ type: 'movie', id, cfg, baseUrl });
        return { id, ms: Math.round(performance.now() - t0), list };
      }));
      for (const r of wRes) {
        warmMs.push(r.ms);
        const got = stableIdsOf(r.list);
        warmPct.push(matchPct(got, expectedIdsFor(r.id)));
        uniqueCounts.push(got.length);
      }
    }

    for (let i = 0; i < staleIds.length; i += 5) {
      const wave = staleIds.slice(i, i + 5);
      const sRes = await Promise.all(wave.map(async (id) => {
        const t0 = performance.now();
        const list = await getStreams({ type: 'movie', id, cfg, baseUrl });
        return { id, ms: Math.round(performance.now() - t0), list };
      }));
      for (const r of sRes) {
        staleMs.push(r.ms);
        stalePct.push(matchPct(stableIdsOf(r.list), expectedIdsFor(r.id)));
      }
    }

    const stages = {
      cold: summarize(coldMs),
      warm: summarize(warmMs),
      stale: summarize(staleMs),
    };
    const avg = (a) => Math.round((a.reduce((x, y) => x + y, 0) / Math.max(1, a.length)) * 10) / 10;
    const initialCompletenessPct = avg(coldPct);
    const eventualCompletenessPct = avg(warmPct);
    const staleCompletenessPct = avg(stalePct);
    const uniqueValidAvg = avg(uniqueCounts);
    const failures = [];
    if (unexpectedUrls.length > 0) failures.push(`unexpected mock URLs (${unexpectedUrls.length}): ${unexpectedUrls.slice(0, 5).join(', ')}`);
    if (!isGlobal && endpointHits.library === 0) failures.push('expected library endpoint hits > 0');
    if (isGlobal && endpointHits.global === 0) failures.push('expected global search endpoint hits > 0');
    if (useNzb && endpointHits.newznab === 0) failures.push('expected newznab endpoint hits > 0');
    if (stages.cold.p95Ms > 2000) failures.push(`cold p95 ${stages.cold.p95Ms}ms > 2000ms`);
    if (stages.warm.p95Ms > 500) failures.push(`warm p95 ${stages.warm.p95Ms}ms > 500ms`);
    if (eventualCompletenessPct < 100) failures.push(`eventual completeness ${eventualCompletenessPct}% < 100%`);

    console.log(JSON.stringify({
      mode,
      run: runIdx,
      torboxMode: tbMod.torboxSearchMode(),
      endpointHits,
      unexpectedRequests: unexpectedUrls.length,
      stages,
      initialCompletenessPct,
      eventualCompletenessPct,
      staleCompletenessPct,
      uniqueValidAvg,
      failures,
    }));
    // Exit immediately while keeping mock fetch active so background stale scrapes never hit the live network.
    process.exit(0);
  } finally {
    // Keep mock fetch active on exit paths too; only clean up indexer config.
    adminSaveIndexers({ newznab: [], torznab: [] });
  }
}

if (process.argv[2] === '--worker') {
  await runWorker(process.argv[3], Number(process.argv[4]));
} else {
  const reportOnly = process.argv.includes('--report-only');
  const summary = [];
  let totalFailures = 0;
  for (const mode of MODES) {
    const runs = [];
    for (let r = 1; r <= RUNS; r++) {
      const stdout = execFileSync(process.execPath, [SELF, '--worker', mode, String(r)], {
        encoding: 'utf8',
        timeout: 120_000,
      }).trim().split('\n').at(-1);
      runs.push(JSON.parse(stdout));
    }
    const agg = {};
    for (const st of ['cold', 'warm', 'stale']) {
      const p95s = runs.map((x) => x.stages[st].p95Ms);
      const medians = runs.map((x) => x.stages[st].medianMs);
      const maxes = runs.map((x) => x.stages[st].maxMs);
      agg[st] = {
        sampleSizePerRun: runs[0].stages[st].count,
        statisticallyMeaningfulP95: runs.every((x) => x.stages[st].statisticallyMeaningfulP95),
        p95PerRun: p95s,
        avgP95: Math.round((p95s.reduce((a, b) => a + b, 0) / RUNS) * 10) / 10,
        worstP95: Math.max(...p95s),
        avgMedian: Math.round((medians.reduce((a, b) => a + b, 0) / RUNS) * 10) / 10,
        worstMax: Math.max(...maxes),
      };
    }
    const failures = runs.flatMap((x) => x.failures.map((f) => `run${x.run}: ${f}`));
    totalFailures += failures.length;
    summary.push({
      mode,
      runs: RUNS,
      torboxMode: runs[0].torboxMode,
      status: failures.length ? 'FAIL' : 'PASS',
      unexpectedRequests: runs.reduce((a, b) => a + b.unexpectedRequests, 0),
      endpointHitsTotal: {
        library: runs.reduce((a, b) => a + b.endpointHits.library, 0),
        global: runs.reduce((a, b) => a + b.endpointHits.global, 0),
        newznab: runs.reduce((a, b) => a + b.endpointHits.newznab, 0),
      },
      stages: agg,
      initialCompletenessPctAvg: Math.round((runs.reduce((a, b) => a + b.initialCompletenessPct, 0) / RUNS) * 10) / 10,
      eventualCompletenessPctAvg: Math.round((runs.reduce((a, b) => a + b.eventualCompletenessPct, 0) / RUNS) * 10) / 10,
      staleCompletenessPctAvg: Math.round((runs.reduce((a, b) => a + b.staleCompletenessPct, 0) / RUNS) * 10) / 10,
      uniqueValidAvg: Math.round((runs.reduce((a, b) => a + b.uniqueValidAvg, 0) / RUNS) * 10) / 10,
      failures,
    });
  }
  console.log(JSON.stringify({ timestamp: new Date().toISOString(), sampleSize: SAMPLE_SIZE, runs: RUNS, reportOnly, totalFailures, summary }, null, 2));
  if (!reportOnly && totalFailures > 0) process.exit(1);
}
