// Comprehensive 9-scenario synthetic benchmark matrix for SimpleTV.
// Usage:
//   node ops/benchmark-matrix.mjs               # strict mode (asserts all SLAs & invariants)
//   node ops/benchmark-matrix.mjs --report-only # prints full JSON metrics without exiting non-zero on SLA breaches
//   node ops/benchmark-matrix.mjs --worker <scenario> <runIdx>  # internal isolated run
//
// Zero network access, zero real credentials, :memory: SQLite only.
// Each scenario runs 3 independent times in isolated Node processes so module-level
// caches, host guards, and TorBox DNS fallback state never bleed across runs.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

const SELF = fileURLToPath(import.meta.url);
const RUNS = 3;

const SCENARIOS = [
  'newznab_off',
  'newznab_on_fast',
  'newznab_delayed',
  'newznab_only_valid',
  'torbox_library_fallback',
  'slow_upstream_sources',
  'cache_modes_cold_warm_stale',
  'concurrent_requests',
  'multi_account_isolation',
];

function pct(arr, p) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
}

function summarize(arr) {
  if (!arr.length) return { count: 0, medianMs: null, p95Ms: null, maxMs: null };
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const medianMs = s.length % 2 ? s[mid] : Math.round(((s[mid - 1] + s[mid]) / 2) * 10) / 10;
  return { count: s.length, medianMs, p95Ms: pct(s, 95), maxMs: s.at(-1) };
}

function md5(str) {
  return crypto.createHash('md5').update(str).digest('hex');
}

function makeHash(n) {
  return n.toString(16).padStart(40, '0');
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

function jsonResp(body, status = 200, headers = {}) {
  return new Response(body === undefined ? '' : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function xmlResp(xml, status = 200) {
  return new Response(xml, {
    status,
    headers: { 'content-type': 'application/xml' },
  });
}

function waitSignal(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('The operation was aborted', 'AbortError'));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('The operation was aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function parseNzbLanguages(list) {
  const langs = new Set();
  for (const s of list) {
    const t = String(s.title || '');
    if (/german|deutsch|\bger\b/i.test(t)) langs.add('german');
    if (/english|\beng\b/i.test(t)) langs.add('english');
  }
  return [...langs].sort();
}

async function runWorker(scenario, runIdx) {
  process.env.DB_PATH = ':memory:';
  process.env.NODE_ENV = 'test';
  const origWarn = console.warn;
  const origErr = console.error;
  console.warn = () => {};
  console.error = () => {};

  const { normalizeConfig } = await import('../server/config.js');
  const { getDb } = await import('../server/db.js');
  const { getStreams } = await import('../server/addon.js');
  const { adminSaveIndexers } = await import('../server/billing.js');
  const { resetHostGuards } = await import('../server/sources/util.js');
  const { torboxSearchMode } = await import('../server/sources/torbox-search.js');

  const origFetch = globalThis.fetch;
  const db = getDb();
  const baseUrl = 'https://bench.invalid';
  const result = {
    scenario,
    run: runIdx,
    stages: {},
    completenessPct: 100,
    uniqueValidAvg: 0,
    languages: [],
    leaks: 0,
    dbIntegrityOk: true,
    failures: [],
    notes: {},
  };

  try {
    resetHostGuards();
    adminSaveIndexers({ newznab: [], torznab: [] });

    if (scenario === 'newznab_off' || scenario === 'newznab_on_fast') {
      const useNzb = scenario === 'newznab_on_fast';
      const ids = Array.from({ length: 20 }, (_, i) => `tt810${runIdx}${String(i).padStart(2, '0')}`);
      const fixtures = new Map(ids.map((id, i) => [id, Array.from({ length: 6 }, (_, j) => ({
        infoHash: makeHash(runIdx * 1000 + 6 * i + j + 1),
        title: `Fixture.2024.${j % 2 || i % 2 ? '1080p' : '2160p'}.German.WEB-DL.Group${j}.mkv`,
        size: 1_000_000_000,
      }))]));
      const byHash = new Map([...fixtures.values()].flat().map((r) => [r.infoHash, r]));
      const nzbById = new Map(ids.map((id) => {
        const url = `https://nzb-mock.invalid/get?id=${id}&apikey=syn-key`;
        const title = `Fixture.2024.2160p.German.NZB.WEB-DL.Mock${id}.mkv`;
        return [id, { url, hash: md5(url), title, size: 2_000_000_000 }];
      }));
      const nzbByHash = new Map([...nzbById.values()].map((n) => [n.hash, n]));

      if (useNzb) {
        adminSaveIndexers({ newznab: [{ name: 'MockNZB', url: 'https://nzb-mock.invalid/api', apiKey: 'syn-key' }] });
      }

      globalThis.fetch = async (input) => {
        const u = String(input);
        if (/cinemeta/.test(u)) { await wait(80); return jsonResp({ meta: { name: 'Fixture', year: 2024 } }); }
        if (/torrentio/.test(u)) { await wait(250); return jsonResp({ streams: fixtures.get(u.match(/tt\d+/)[0]) }); }
        if (/zilean/.test(u)) { await wait(2900); return jsonResp([]); }
        if (/search-api/.test(u)) {
          await wait(Number(u.match(/tt(\d+)/)[1]) % 2 ? 150 : 2400);
          return jsonResp({ success: true, data: { torrents: [] } });
        }
        if (/nzb-mock\.invalid\/api/.test(u)) {
          const digits = new URL(u).searchParams.get('imdbid');
          const item = nzbById.get(`tt${digits}`);
          await wait(10);
          return xmlResp(nzbXml(item ? [item] : []));
        }
        if (/usenet\/checkcached/.test(u)) {
          await wait(40);
          const hashes = [...new Set([...nzbByHash.keys()])];
          return jsonResp({
            success: true,
            data: hashes.map((h) => ({ hash: h, files: [{ id: 1, name: nzbByHash.get(h).title, size: 2_000_000_000 }] })),
          });
        }
        if (/torrents\/checkcached/.test(u)) {
          const rows = new URL(u).searchParams.get('hash').split(',').map((h) => byHash.get(h)).filter(Boolean);
          await wait(120);
          return jsonResp({ data: rows.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
        }
        if (/list_movies/.test(u)) return jsonResp({ status: 'ok', data: { movies: [] } });
        return jsonResp({ error: 'unmocked' }, 404);
      };

      const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'syn-bench-key', disableUncached: true, preferredLang: ['german'] });
      const coldMs = [];
      const warmMs = [];
      const allUniqueCounts = [];
      let totalExpected = 0;
      let totalMatched = 0;
      const langSet = new Set();

      for (let i = 0; i < ids.length; i += 5) {
        const wave = ids.slice(i, i + 5);
        const cRes = await Promise.all(wave.map(async (id) => {
          const t0 = performance.now();
          const list = await getStreams({ type: 'movie', id, cfg, baseUrl });
          return { id, ms: Math.round(performance.now() - t0), list };
        }));
        for (const r of cRes) coldMs.push(r.ms);
        await wait(1900);
        for (const id of wave) {
          if (db.scrapes.get(id)?.found !== 6) result.dbIntegrityOk = false;
        }
        const wRes = await Promise.all(wave.map(async (id) => {
          const t0 = performance.now();
          const list = await getStreams({ type: 'movie', id, cfg, baseUrl });
          return { id, ms: Math.round(performance.now() - t0), list };
        }));
        for (const r of wRes) {
          warmMs.push(r.ms);
          const names = new Set(r.list.map((s) => s.behaviorHints?.filename));
          const expected = fixtures.get(r.id).map((f) => f.title);
          if (useNzb) expected.push(nzbById.get(r.id).title);
          totalExpected += expected.length;
          totalMatched += expected.filter((e) => names.has(e)).length;
          allUniqueCounts.push(names.size);
          for (const l of parseNzbLanguages(r.list)) langSet.add(l);
        }
      }

      result.stages.cold = summarize(coldMs);
      result.stages.warm = summarize(warmMs);
      result.completenessPct = Math.round((totalMatched / Math.max(1, totalExpected)) * 1000) / 10;
      result.uniqueValidAvg = Math.round((allUniqueCounts.reduce((a, b) => a + b, 0) / allUniqueCounts.length) * 10) / 10;
      result.languages = [...langSet].sort();
      if (result.stages.cold.p95Ms > 2000) result.failures.push(`cold p95 ${result.stages.cold.p95Ms} > 2000`);
      if (result.stages.warm.p95Ms > 500) result.failures.push(`warm p95 ${result.stages.warm.p95Ms} > 500`);
      if (result.completenessPct < 100) result.failures.push(`completeness ${result.completenessPct}% < 100%`);
      if (!result.dbIntegrityOk) result.failures.push('DB snapshot incomplete');
    } else if (scenario === 'newznab_delayed') {
      adminSaveIndexers({ newznab: [{ name: 'SlowNZB', url: 'https://slow-nzb.invalid/api', apiKey: 'syn-key' }] });
      const idA = `tt820${runIdx}01`; // warm DB already has German 4K
      const idB = `tt820${runIdx}02`; // warm DB has ONLY English 1080p; German only in delayed Newznab
      const rowsA = [1, 2, 3].map((j) => ({ infoHash: makeHash(runIdx * 100 + j), title: `Alpha.2024.2160p.German.WEB-DL.G${j}.mkv`, size: 1e9, seeders: 10, source: 'Torrentio' }));
      const rowsB = [1, 2, 3].map((j) => ({ infoHash: makeHash(runIdx * 100 + 10 + j), title: `Beta.2024.1080p.English.WEB-DL.G${j}.mkv`, size: 1e9, seeders: 10, source: 'Torrentio' }));
      db.torrents.saveForStremId(idA, rowsA);
      db.scrapes.record(idA, rowsA.length);
      db.torrents.saveForStremId(idB, rowsB);
      db.scrapes.record(idB, rowsB.length);
      const nzbA = { url: `https://slow-nzb.invalid/dl/${idA}`, title: 'Alpha.2024.2160p.German.NZB.Delayed.mkv', size: 2e9 };
      const nzbB = { url: `https://slow-nzb.invalid/dl/${idB}`, title: 'Beta.2024.2160p.German.NZB.OnlyGerman.mkv', size: 2e9 };
      nzbA.hash = md5(nzbA.url);
      nzbB.hash = md5(nzbB.url);
      const allTorrents = new Map([...rowsA, ...rowsB].map((r) => [r.infoHash, r]));
      const allNzbs = new Map([[nzbA.hash, nzbA], [nzbB.hash, nzbB]]);

      globalThis.fetch = async (input) => {
        const u = String(input);
        if (/cinemeta/.test(u)) return jsonResp({ meta: { name: u.includes(idA) ? 'Alpha' : 'Beta', year: 2024 } });
        if (/search-api/.test(u)) return jsonResp({ success: true, data: { torrents: [] } });
        if (/slow-nzb\.invalid\/api/.test(u)) {
          await wait(700);
          const digits = new URL(u).searchParams.get('imdbid');
          const item = `tt${digits}` === idA ? nzbA : nzbB;
          return xmlResp(nzbXml([item]));
        }
        if (/usenet\/checkcached/.test(u)) {
          await wait(40);
          return jsonResp({
            success: true,
            data: [...allNzbs.values()].map((n) => ({ hash: n.hash, files: [{ id: 1, name: n.title, size: n.size }] })),
          });
        }
        if (/torrents\/checkcached/.test(u)) {
          const rows = new URL(u).searchParams.get('hash').split(',').map((h) => allTorrents.get(h)).filter(Boolean);
          await wait(80);
          return jsonResp({ data: rows.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
        }
        return jsonResp({ error: 'unmocked' }, 404);
      };

      const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'syn-delay-key', disableUncached: true, preferredLang: ['german'] });
      const t0A = performance.now();
      const firstA = await getStreams({ type: 'movie', id: idA, cfg, baseUrl });
      const msA = Math.round(performance.now() - t0A);
      // Wait for delayed Newznab to finish caching, then confirm next warm request gets all 4 streams (no permanent loss).
      await wait(850);
      const secondA = await getStreams({ type: 'movie', id: idA, cfg, baseUrl });
      const hasNzbAAfter = secondA.some((s) => s.behaviorHints?.filename === nzbA.title);

      // Subcase B: DB only has English, user prefers German -> must wait for delayed German Newznab.
      const t0B = performance.now();
      const listB = await getStreams({ type: 'movie', id: idB, cfg, baseUrl });
      const msB = Math.round(performance.now() - t0B);
      const hasGermanB = listB.some((s) => /German/i.test(s.behaviorHints?.filename || ''));

      result.stages.warm_with_pref_present = summarize([msA]);
      result.stages.warm_waiting_for_pref_nzb = summarize([msB]);
      result.notes = { firstACount: firstA.length, secondACount: secondA.length, hasNzbAAfter, hasGermanB };
      result.uniqueValidAvg = Math.round(((secondA.length + listB.length) / 2) * 10) / 10;
      const expectedHits = (hasNzbAAfter ? 1 : 0) + (hasGermanB ? 1 : 0);
      result.completenessPct = expectedHits * 50;
      result.languages = [...new Set([...parseNzbLanguages(secondA), ...parseNzbLanguages(listB)])].sort();
      if (msA > 500) result.failures.push(`warm_with_pref_present ${msA}ms > 500ms`);
      if (!hasNzbAAfter) result.failures.push('delayed Newznab missing after background warm cache');
      if (!hasGermanB) result.failures.push('preferred German Newznab dropped when DB lacked German');
    } else if (scenario === 'newznab_only_valid') {
      adminSaveIndexers({ newznab: [{ name: 'OnlyNZB', url: 'https://only-nzb.invalid/api', apiKey: 'syn-key' }] });
      const id = `tt830${runIdx}01`;
      const nzbs = [
        { url: `https://only-nzb.invalid/dl/${id}-de`, title: 'Exclusive.2024.2160p.German.WEB-DL.NZB.mkv', size: 3e9 },
        { url: `https://only-nzb.invalid/dl/${id}-en`, title: 'Exclusive.2024.1080p.English.WEB-DL.NZB.mkv', size: 1.5e9 },
      ].map((n) => ({ ...n, hash: md5(n.url) }));

      globalThis.fetch = async (input) => {
        const u = String(input);
        if (/cinemeta/.test(u)) { await wait(50); return jsonResp({ meta: { name: 'Exclusive', year: 2024 } }); }
        if (/zilean/.test(u)) { await wait(2900); return jsonResp([]); }
        if (/only-nzb\.invalid\/api/.test(u)) { await wait(100); return xmlResp(nzbXml(nzbs)); }
        if (/usenet\/checkcached/.test(u)) {
          await wait(60);
          return jsonResp({ success: true, data: nzbs.map((n) => ({ hash: n.hash, files: [{ id: 1, name: n.title, size: n.size }] })) });
        }
        if (/search-api/.test(u)) { await wait(150); return jsonResp({ success: true, data: { torrents: [] } }); }
        if (/torrentio|stremthru|torrentsdb|peerflix|therarbg|limetorrents|torrentdownloads|yts|eztv|tpb|solidtorrents|knaben|torrents-csv|bitsearch/.test(u)) {
          return jsonResp({ streams: [], results: [], hits: [], torrents: [] });
        }
        return jsonResp({ error: 'unmocked' }, 404);
      };

      const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'syn-only-nzb', disableUncached: true, preferredLang: ['german'] });
      const t0 = performance.now();
      const list = await getStreams({ type: 'movie', id, cfg, baseUrl });
      const coldMs = Math.round(performance.now() - t0);
      await wait(100);
      const t1 = performance.now();
      const warm = await getStreams({ type: 'movie', id, cfg, baseUrl });
      const warmMs = Math.round(performance.now() - t1);

      result.stages.cold = summarize([coldMs]);
      result.stages.warm = summarize([warmMs]);
      const names = new Set(list.map((s) => s.behaviorHints?.filename));
      const matched = nzbs.filter((n) => names.has(n.title)).length;
      result.completenessPct = Math.round((matched / nzbs.length) * 100);
      result.uniqueValidAvg = names.size;
      result.languages = parseNzbLanguages(list);
      if (coldMs > 2000) result.failures.push(`cold ${coldMs}ms > 2000ms`);
      if (matched !== 2) result.failures.push(`expected 2 valid NZBs, got ${matched}`);
      if (warm.length !== 2) result.failures.push(`warm expected 2 NZBs, got ${warm.length}`);
    } else if (scenario === 'torbox_library_fallback') {
      adminSaveIndexers({ newznab: [{ name: 'FastNZB', url: 'https://fast-nzb.invalid/api', apiKey: 'syn-key' }] });
      const id = `tt840${runIdx}01`;
      const pubRows = [1, 2, 3].map((j) => ({ infoHash: makeHash(runIdx * 200 + j), title: `LibShow.2024.2160p.German.WEB-DL.G${j}.mkv`, size: 1e9, seeders: 10, source: 'Torrentio' }));
      const libRow = { hash: makeHash(runIdx * 200 + 99), name: 'LibShow.2024.2160p.English.TorBoxLib.mkv', download_type: 'torrent', size: 1.8e9 };
      const byHash = new Map([...pubRows.map((r) => [r.infoHash, r]), [libRow.hash, { infoHash: libRow.hash, title: libRow.name, size: libRow.size }]]);

      globalThis.fetch = async (input) => {
        const u = String(input);
        if (/cinemeta/.test(u)) { await wait(50); return jsonResp({ meta: { name: 'LibShow', year: 2024 } }); }
        if (/search-api/.test(u)) {
          const err = new Error('fetch failed');
          err.cause = { code: 'ENOTFOUND' };
          throw err;
        }
        if (/downloads\/search/.test(u)) {
          await wait(1400);
          return jsonResp({ success: true, data: [libRow] });
        }
        if (/torrentio/.test(u)) { await wait(200); return jsonResp({ streams: u.includes(id) ? pubRows : [] }); }
        if (/zilean/.test(u)) { await wait(2900); return jsonResp([]); }
        if (/fast-nzb\.invalid\/api/.test(u)) { await wait(20); return xmlResp(nzbXml([])); }
        if (/torrents\/checkcached/.test(u)) {
          const rows = new URL(u).searchParams.get('hash').split(',').map((h) => byHash.get(h)).filter(Boolean);
          await wait(80);
          return jsonResp({ data: rows.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
        }
        if (/list_movies/.test(u)) return jsonResp({ status: 'ok', data: { movies: [] } });
        return jsonResp({ error: 'unmocked' }, 404);
      };

      const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'syn-lib-key', disableUncached: true, preferredLang: ['german'] });
      const t0 = performance.now();
      const cold = await getStreams({ type: 'movie', id, cfg, baseUrl });
      const coldMs = Math.round(performance.now() - t0);
      await wait(1800);
      const t1 = performance.now();
      const warm = await getStreams({ type: 'movie', id, cfg, baseUrl });
      const warmMs = Math.round(performance.now() - t1);

      // Recovery check: when public snapshot is missing/invalidated, library fallback item MUST be returned!
      const idMiss = `tt840${runIdx}02`;
      db.titles.put(`movie:${idMiss}`, { name: 'LibShow', year: 2024 });
      db.torrents.saveForStremId(idMiss, []);
      const rec = await getStreams({ type: 'movie', id: idMiss, cfg, baseUrl });
      const recovered = rec.some((s) => s.behaviorHints?.filename === libRow.name);

      result.stages.cold = summarize([coldMs]);
      result.stages.warm = summarize([warmMs]);
      result.uniqueValidAvg = warm.length;
      result.completenessPct = (cold.length >= 3 && warm.length >= 3 && recovered) ? 100 : Math.round(((cold.length >= 3 ? 1 : 0) + (warm.length >= 3 ? 1 : 0) + (recovered ? 1 : 0)) / 3 * 100);
      result.languages = [...new Set([...parseNzbLanguages(warm), ...parseNzbLanguages(rec)])].sort();
      result.notes = { mode: torboxSearchMode(), coldCount: cold.length, warmCount: warm.length, recovered };
      if (torboxSearchMode() !== 'library-fallback') result.failures.push('did not enter library-fallback');
      if (coldMs > 2000) result.failures.push(`cold ${coldMs}ms > 2000ms`);
      if (warmMs > 500) result.failures.push(`warm ${warmMs}ms > 500ms`);
      if (!recovered) result.failures.push('library fallback did not recover missing public result');
    } else if (scenario === 'slow_upstream_sources') {
      adminSaveIndexers({ newznab: [{ name: 'FastNZB', url: 'https://slow-test-nzb.invalid/api', apiKey: 'syn-key' }] });
      const ids = Array.from({ length: 4 }, (_, i) => `tt850${runIdx}0${i}`);
      const fixtures = new Map(ids.map((id, i) => [id, Array.from({ length: 6 }, (_, j) => ({
        infoHash: makeHash(runIdx * 300 + i * 10 + j + 1),
        title: `SlowTest.2024.${j % 2 ? '1080p' : '2160p'}.German.WEB-DL.G${j}.mkv`,
        size: 1e9,
      }))]));
      const byHash = new Map([...fixtures.values()].flat().map((r) => [r.infoHash, r]));
      let tdbHits = 0;

      globalThis.fetch = async (input, init = {}) => {
        const u = String(input);
        if (/cinemeta/.test(u)) { await wait(50); return jsonResp({ meta: { name: 'SlowTest', year: 2024 } }); }
        if (/torrentio/.test(u)) { await wait(200); return jsonResp({ streams: fixtures.get(u.match(/tt\d+/)[0]) }); }
        if (/solidtorrents/.test(u)) { await waitSignal(3200, init?.signal); return jsonResp({ results: [] }); }
        if (/bitsearch/.test(u)) { await waitSignal(3000, init?.signal); return new Response('', { status: 200, headers: { 'content-type': 'text/html' } }); }
        if (/peerflix/.test(u)) { await waitSignal(2800, init?.signal); return jsonResp({ streams: [] }); }
        if (/torrentsdb/.test(u)) { tdbHits++; return jsonResp({ error: 'rate limited' }, 429, { 'retry-after': '120' }); }
        if (/search-api/.test(u)) { await wait(120); return jsonResp({ success: true, data: { torrents: [] } }); }
        if (/slow-test-nzb\.invalid\/api/.test(u)) { await wait(20); return xmlResp(nzbXml([])); }
        if (/torrents\/checkcached/.test(u)) {
          const rows = new URL(u).searchParams.get('hash').split(',').map((h) => byHash.get(h)).filter(Boolean);
          await wait(90);
          return jsonResp({ data: rows.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
        }
        if (/list_movies/.test(u)) return jsonResp({ status: 'ok', data: { movies: [] } });
        return jsonResp({ error: 'unmocked' }, 404);
      };

      const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'syn-slow-key', disableUncached: true, preferredLang: ['german'] });
      const coldMs = [];
      const warmMs = [];
      let total = 0;
      const langSet = new Set();
      for (const id of ids) {
        const t0 = performance.now();
        const c = await getStreams({ type: 'movie', id, cfg, baseUrl });
        coldMs.push(Math.round(performance.now() - t0));
        total += c.length;
        for (const l of parseNzbLanguages(c)) langSet.add(l);
      }
      const deadline = Date.now() + 6000;
      while (Date.now() < deadline && !ids.every((id) => db.scrapes.get(id)?.found === 6)) {
        await wait(50);
      }
      for (const id of ids) {
        const t1 = performance.now();
        const w = await getStreams({ type: 'movie', id, cfg, baseUrl });
        warmMs.push(Math.round(performance.now() - t1));
        if (w.length < 6) result.failures.push(`warm ${id} returned ${w.length} < 6`);
      }
      result.stages.cold = summarize(coldMs);
      result.stages.warm = summarize(warmMs);
      result.uniqueValidAvg = Math.round((total / ids.length) * 10) / 10;
      result.completenessPct = Math.round((total / (ids.length * 6)) * 100);
      result.languages = [...langSet].sort();
      result.notes = { torrentsdbRequestsAfter429: tdbHits };
      if (tdbHits > 1) result.failures.push(`TorrentsDB not backed off on 429 (hits=${tdbHits})`);
      if (result.stages.cold.p95Ms > 2000) result.failures.push(`cold p95 ${result.stages.cold.p95Ms} > 2000`);
      if (result.stages.warm.p95Ms > 500) result.failures.push(`warm p95 ${result.stages.warm.p95Ms} > 500`);
    } else if (scenario === 'cache_modes_cold_warm_stale') {
      adminSaveIndexers({ newznab: [{ name: 'CacheNZB', url: 'https://cache-nzb.invalid/api', apiKey: 'syn-key' }] });
      const ids = Array.from({ length: 10 }, (_, i) => `tt860${runIdx}${String(i).padStart(2, '0')}`);
      const baseRows = new Map(ids.map((id, i) => [id, [1, 2, 3].map((j) => ({
        infoHash: makeHash(runIdx * 500 + i * 10 + j),
        title: `CacheTest.2024.${j === 1 ? '2160p' : '1080p'}.German.WEB-DL.G${j}.mkv`,
        size: 1e9,
        seeders: 10,
        source: 'Torrentio',
      }))]));
      const lateRows = new Map(ids.map((id, i) => [id, {
        infoHash: makeHash(runIdx * 500 + i * 10 + 9),
        title: `CacheTest.2024.2160p.English.Late.G9.mkv`,
        size: 2e9,
        seeders: 50,
        source: 'Zilean',
      }]));
      let phase = 'cold';
      const byHash = new Map([
        ...[...baseRows.values()].flat().map((r) => [r.infoHash, r]),
        ...[...lateRows.values()].map((r) => [r.infoHash, r]),
      ]);

      globalThis.fetch = async (input) => {
        const u = String(input);
        if (/cinemeta/.test(u)) { await wait(50); return jsonResp({ meta: { name: 'CacheTest', year: 2024 } }); }
        if (/torrentio/.test(u)) {
          const id = u.match(/tt\d+/)[0];
          await wait(200);
          return jsonResp({ streams: baseRows.get(id) });
        }
        if (/zilean/.test(u)) {
          const id = u.match(/tt\d+/)[0];
          await wait(phase === 'cold' ? 1600 : 2500);
          const late = lateRows.get(id);
          return jsonResp(phase === 'stale' ? [{ info_hash: late.infoHash, raw_title: late.title, size: late.size }] : []);
        }
        if (/cache-nzb\.invalid\/api/.test(u)) { await wait(15); return xmlResp(nzbXml([])); }
        if (/search-api/.test(u)) { await wait(100); return jsonResp({ success: true, data: { torrents: [] } }); }
        if (/torrents\/checkcached/.test(u)) {
          const rows = new URL(u).searchParams.get('hash').split(',').map((h) => byHash.get(h)).filter(Boolean);
          await wait(80);
          return jsonResp({ data: rows.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
        }
        if (/list_movies/.test(u)) return jsonResp({ status: 'ok', data: { movies: [] } });
        return jsonResp({ error: 'unmocked' }, 404);
      };

      const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'syn-modes-key', disableUncached: true, preferredLang: ['german'] });
      const coldMs = [];
      const warmMs = [];
      const staleMs = [];

      // Cold
      phase = 'cold';
      for (const id of ids) {
        const t0 = performance.now();
        await getStreams({ type: 'movie', id, cfg, baseUrl });
        coldMs.push(Math.round(performance.now() - t0));
      }
      await wait(1900);
      for (const id of ids) {
        if (db.torrents.listForStremId(id).length !== 3) result.dbIntegrityOk = false;
      }

      // Warm
      phase = 'warm';
      for (const id of ids) {
        const t0 = performance.now();
        await getStreams({ type: 'movie', id, cfg, baseUrl });
        warmMs.push(Math.round(performance.now() - t0));
      }

      // Stale (distinct 10 IDs pre-seeded with expired scrapedAt so HTTP cache never masks the stale scrape!)
      const staleIds = Array.from({ length: 10 }, (_, i) => `tt869${runIdx}${String(i).padStart(2, '0')}`);
      for (let i = 0; i < staleIds.length; i++) {
        const sid = staleIds[i];
        const rows = [1, 2, 3].map((j) => ({
          infoHash: makeHash(runIdx * 500 + 200 + i * 10 + j),
          title: `CacheTest.2024.${j === 1 ? '2160p' : '1080p'}.German.WEB-DL.G${j}.mkv`,
          size: 1e9,
          seeders: 10,
          source: 'Torrentio',
        }));
        const late = {
          infoHash: makeHash(runIdx * 500 + 200 + i * 10 + 9),
          title: 'CacheTest.2024.2160p.English.Late.G9.mkv',
          size: 2e9,
          seeders: 50,
          source: 'Zilean',
        };
        baseRows.set(sid, rows);
        lateRows.set(sid, late);
        for (const r of rows) byHash.set(r.infoHash, r);
        byHash.set(late.infoHash, late);
        db.titles.put(`movie:${sid}`, { name: 'CacheTest', year: 2024 });
        db.torrents.saveForStremId(sid, rows);
        db.scrapes.record(sid, 3, Date.now() - 2 * 3600_000);
      }
      phase = 'stale';
      for (const sid of staleIds) {
        const t0 = performance.now();
        await getStreams({ type: 'movie', id: sid, cfg, baseUrl });
        staleMs.push(Math.round(performance.now() - t0));
      }
      // Wait for background stale refreshes to persist complete 4-item sets (3 base + 1 late).
      await wait(2900);
      let fullAfterStale = 0;
      for (const sid of staleIds) {
        const saved = db.torrents.listForStremId(sid);
        if (saved.length === 4) fullAfterStale++;
      }
      result.dbIntegrityOk = result.dbIntegrityOk && fullAfterStale === staleIds.length;
      result.stages.cold = summarize(coldMs);
      result.stages.warm = summarize(warmMs);
      result.stages.stale = summarize(staleMs);
      result.completenessPct = Math.round((fullAfterStale / staleIds.length) * 100);
      result.uniqueValidAvg = Math.round(((fullAfterStale * 4 + (staleIds.length - fullAfterStale) * 3) / staleIds.length) * 10) / 10;
      result.languages = ['english', 'german'];
      result.notes = { fullAfterStale, totalIds: staleIds.length };
      if (result.stages.cold.p95Ms > 2000) result.failures.push(`cold p95 ${result.stages.cold.p95Ms} > 2000`);
      if (result.stages.warm.p95Ms > 500) result.failures.push(`warm p95 ${result.stages.warm.p95Ms} > 500`);
      if (!result.dbIntegrityOk) result.failures.push(`stale background persistence incomplete (${fullAfterStale}/${staleIds.length})`);
    } else if (scenario === 'concurrent_requests') {
      adminSaveIndexers({ newznab: [{ name: 'ConcNZB', url: 'https://conc-nzb.invalid/api', apiKey: 'syn-key' }] });
      const sameId = `tt870${runIdx}00`;
      const distinctIds = Array.from({ length: 5 }, (_, i) => `tt870${runIdx}0${i + 1}`);
      const allIds = [sameId, ...distinctIds];
      const fixtures = new Map(allIds.map((id, i) => [id, [1, 2, 3].map((j) => ({
        infoHash: makeHash(runIdx * 700 + i * 10 + j),
        title: `Conc.2024.${j === 1 ? '2160p' : '1080p'}.German.WEB-DL.G${j}.mkv`,
        size: 1e9,
      }))]));
      const byHash = new Map([...fixtures.values()].flat().map((r) => [r.infoHash, r]));
      const torrentioCounts = new Map();
      const nzbCounts = new Map();

      globalThis.fetch = async (input) => {
        const u = String(input);
        if (/cinemeta/.test(u)) { await wait(50); return jsonResp({ meta: { name: 'Conc', year: 2024 } }); }
        if (/torrentio/.test(u)) {
          const id = u.match(/tt\d+/)[0];
          torrentioCounts.set(id, (torrentioCounts.get(id) || 0) + 1);
          await wait(220);
          return jsonResp({ streams: fixtures.get(id) });
        }
        if (/conc-nzb\.invalid\/api/.test(u)) {
          const digits = new URL(u).searchParams.get('imdbid');
          const id = `tt${digits}`;
          nzbCounts.set(id, (nzbCounts.get(id) || 0) + 1);
          await wait(80);
          return xmlResp(nzbXml([]));
        }
        if (/zilean/.test(u)) { await wait(1600); return jsonResp([]); }
        if (/search-api/.test(u)) { await wait(100); return jsonResp({ success: true, data: { torrents: [] } }); }
        if (/torrents\/checkcached/.test(u)) {
          const rows = new URL(u).searchParams.get('hash').split(',').map((h) => byHash.get(h)).filter(Boolean);
          await wait(90);
          return jsonResp({ data: rows.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
        }
        if (/list_movies/.test(u)) return jsonResp({ status: 'ok', data: { movies: [] } });
        return jsonResp({ error: 'unmocked' }, 404);
      };

      const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'syn-conc-key', disableUncached: true, preferredLang: ['german'] });
      const batch = [sameId, sameId, sameId, sameId, sameId, ...distinctIds];
      const out = await Promise.all(batch.map(async (id) => {
        const t0 = performance.now();
        const list = await getStreams({ type: 'movie', id, cfg, baseUrl });
        return { id, ms: Math.round(performance.now() - t0), count: list.length };
      }));
      await wait(1800);
      const ms = out.map((x) => x.ms);
      result.stages.concurrent_cold = summarize(ms);
      result.uniqueValidAvg = Math.round((out.reduce((a, b) => a + b.count, 0) / out.length) * 10) / 10;
      result.completenessPct = Math.round((out.filter((x) => x.count === 3).length / out.length) * 100);
      result.languages = ['german'];
      result.notes = {
        sameIdTorrentioCalls: torrentioCounts.get(sameId) || 0,
        sameIdNewznabCalls: nzbCounts.get(sameId) || 0,
      };
      if (result.stages.concurrent_cold.p95Ms > 2000) result.failures.push(`concurrent p95 ${result.stages.concurrent_cold.p95Ms} > 2000`);
      if ((torrentioCounts.get(sameId) || 0) !== 1) result.failures.push(`expected 1 coalesced torrentio call for ${sameId}, got ${torrentioCounts.get(sameId)}`);
      if ((nzbCounts.get(sameId) || 0) !== 1) result.failures.push(`expected 1 coalesced newznab call for ${sameId}, got ${nzbCounts.get(sameId)}`);
    } else if (scenario === 'multi_account_isolation') {
      const { _setLookup } = await import('../server/ssrf.js');
      _setLookup(async () => [{ address: '93.184.216.34' }]);
      const id = `tt880${runIdx}01`;
      const pubRow = { infoHash: makeHash(runIdx * 900 + 1), title: 'Shared.2024.1080p.English.WEB-DL.Pub.mkv', size: 1e9, seeders: 20, source: 'Torrentio' };
      const privA = { hash: makeHash(runIdx * 900 + 10), raw_title: 'Shared.2024.2160p.German.PrivA.mkv', size: 2e9, cached: true };
      const privB = { hash: makeHash(runIdx * 900 + 20), raw_title: 'Shared.2024.2160p.German.PrivB.mkv', size: 2e9, cached: true };
      const nzbA = { url: `https://acct-a.invalid/dl/${id}?apikey=key-a`, title: 'Shared.2024.2160p.German.NzbA.mkv', size: 2e9 };
      const nzbB = { url: `https://acct-b.invalid/dl/${id}?apikey=key-b`, title: 'Shared.2024.2160p.German.NzbB.mkv', size: 2e9 };
      nzbA.hash = md5(nzbA.url);
      nzbB.hash = md5(nzbB.url);
      const files = new Map([
        [pubRow.infoHash, pubRow.title],
        [privA.hash, privA.raw_title],
        [privB.hash, privB.raw_title],
        [nzbA.hash, nzbA.title],
        [nzbB.hash, nzbB.title],
      ]);

      globalThis.fetch = async (input, init = {}) => {
        const u = String(input);
        const auth = String(init.headers?.authorization || '');
        const isA = auth.includes('tb-acct-a');
        if (/cinemeta/.test(u)) return jsonResp({ meta: { name: 'Shared', year: 2024 } });
        if (/torrentio/.test(u)) { await wait(120); return jsonResp({ streams: [pubRow] }); }
        if (/search-api/.test(u)) {
          await wait(120);
          return jsonResp({ success: true, data: { torrents: [isA ? privA : privB] } });
        }
        if (/acct-a\.invalid\/api/.test(u)) {
          if (!u.includes('key-a')) return xmlResp('', 403);
          return xmlResp(nzbXml([nzbA]));
        }
        if (/acct-b\.invalid\/api/.test(u)) {
          if (!u.includes('key-b')) return xmlResp('', 403);
          return xmlResp(nzbXml([nzbB]));
        }
        if (/usenet\/checkcached/.test(u)) {
          const item = isA ? nzbA : nzbB;
          return jsonResp({ success: true, data: [{ hash: item.hash, files: [{ id: 1, name: item.title, size: item.size }] }] });
        }
        if (/torrents\/checkcached/.test(u)) {
          const hashes = new URL(u).searchParams.get('hash').split(',');
          const allowed = isA ? new Set([pubRow.infoHash, privA.hash]) : new Set([pubRow.infoHash, privB.hash]);
          return jsonResp({ data: hashes.filter((h) => allowed.has(h)).map((h) => ({ hash: h, files: [{ id: 1, name: files.get(h), size: 1e9 }] })) });
        }
        if (/list_movies/.test(u)) return jsonResp({ status: 'ok', data: { movies: [] } });
        return jsonResp({ error: 'unmocked' }, 404);
      };

      const cfgA = normalizeConfig({
        provider: 'torbox', providerKey: 'tb-acct-a', disableUncached: true, preferredLang: ['german'],
        userNewznab: [{ name: 'IdxA', url: 'https://acct-a.invalid/api', apiKey: 'key-a' }],
      });
      const cfgB = normalizeConfig({
        provider: 'torbox', providerKey: 'tb-acct-b', disableUncached: true, preferredLang: ['german'],
        userNewznab: [{ name: 'IdxB', url: 'https://acct-b.invalid/api', apiKey: 'key-b' }],
      });

      const t0 = performance.now();
      const [resA, resB] = await Promise.all([
        getStreams({ type: 'movie', id, cfg: cfgA, baseUrl }),
        getStreams({ type: 'movie', id, cfg: cfgB, baseUrl }),
      ]);
      const elapsed = Math.round(performance.now() - t0);
      const titlesA = resA.map((s) => s.behaviorHints?.filename || '');
      const titlesB = resB.map((s) => s.behaviorHints?.filename || '');
      let leaks = 0;
      if (titlesA.some((t) => /PrivB|NzbB/.test(t))) leaks++;
      if (titlesB.some((t) => /PrivA|NzbA/.test(t))) leaks++;
      const dbHashes = new Set(db.torrents.listForStremId(id).map((r) => r.infoHash));
      if (dbHashes.has(privA.hash) || dbHashes.has(privB.hash)) leaks++;

      const okA = titlesA.includes(pubRow.title) && titlesA.includes(privA.raw_title) && titlesA.includes(nzbA.title);
      const okB = titlesB.includes(pubRow.title) && titlesB.includes(privB.raw_title) && titlesB.includes(nzbB.title);
      result.stages.concurrent_accounts = summarize([elapsed]);
      result.leaks = leaks;
      result.uniqueValidAvg = (titlesA.length + titlesB.length) / 2;
      result.completenessPct = (okA && okB) ? 100 : (okA || okB ? 50 : 0);
      result.languages = [...new Set([...parseNzbLanguages(resA), ...parseNzbLanguages(resB)])].sort();
      result.dbIntegrityOk = !dbHashes.has(privA.hash) && !dbHashes.has(privB.hash);
      if (leaks > 0) result.failures.push(`cross-account leaks detected: ${leaks}`);
      if (!okA || !okB) result.failures.push(`account results incomplete (okA=${okA}, okB=${okB})`);
    }
  } finally {
    globalThis.fetch = origFetch;
    console.warn = origWarn;
    console.error = origErr;
    adminSaveIndexers({ newznab: [], torznab: [] });
  }

  console.log(JSON.stringify(result));
}

if (process.argv[2] === '--worker') {
  const scenario = process.argv[3];
  const runIdx = Number(process.argv[4]);
  await runWorker(scenario, runIdx);
} else {
  const reportOnly = process.argv.includes('--report-only');
  const summary = [];
  let totalFailures = 0;

  for (const scenario of SCENARIOS) {
    const runs = [];
    for (let r = 1; r <= RUNS; r++) {
      const stdout = execFileSync(process.execPath, [SELF, '--worker', scenario, String(r)], {
        encoding: 'utf8',
        timeout: 60_000,
      }).trim().split('\n').at(-1);
      runs.push(JSON.parse(stdout));
    }
    const stageNames = [...new Set(runs.flatMap((x) => Object.keys(x.stages)))];
    const aggStages = {};
    for (const st of stageNames) {
      const p95s = runs.map((x) => x.stages[st]?.p95Ms).filter((v) => v != null);
      const medians = runs.map((x) => x.stages[st]?.medianMs).filter((v) => v != null);
      const maxes = runs.map((x) => x.stages[st]?.maxMs).filter((v) => v != null);
      aggStages[st] = {
        p95PerRun: p95s,
        avgP95: Math.round((p95s.reduce((a, b) => a + b, 0) / p95s.length) * 10) / 10,
        worstP95: Math.max(...p95s),
        avgMedian: Math.round((medians.reduce((a, b) => a + b, 0) / medians.length) * 10) / 10,
        worstMax: Math.max(...maxes),
      };
    }
    const failures = runs.flatMap((x) => x.failures.map((f) => `run${x.run}: ${f}`));
    totalFailures += failures.length;
    summary.push({
      scenario,
      runs: RUNS,
      status: failures.length ? 'FAIL' : 'PASS',
      stages: aggStages,
      completenessPctAvg: Math.round((runs.reduce((a, b) => a + b.completenessPct, 0) / RUNS) * 10) / 10,
      uniqueValidAvg: Math.round((runs.reduce((a, b) => a + b.uniqueValidAvg, 0) / RUNS) * 10) / 10,
      languages: [...new Set(runs.flatMap((x) => x.languages))].sort(),
      leaks: runs.reduce((a, b) => a + b.leaks, 0),
      dbIntegrityOk: runs.every((x) => x.dbIntegrityOk),
      failures,
    });
  }

  console.log(JSON.stringify({ timestamp: new Date().toISOString(), reportOnly, totalFailures, summary }, null, 2));
  if (!reportOnly && totalFailures > 0) {
    process.exit(1);
  }
}
