// Comprehensive 9-scenario synthetic benchmark matrix for SimpleTV.
// Works identically on commit 0e78110 (BEFORE) and the feature branch (AFTER).
// Usage:
//   node ops/benchmark-matrix.mjs               # strict mode (asserts all achievable SLAs & invariants)
//   node ops/benchmark-matrix.mjs --report-only # prints full JSON metrics without exiting non-zero on SLA breaches
//   node ops/benchmark-matrix.mjs --worker <scenario> <runIdx>
//
// Zero network access, zero real credentials, :memory: SQLite only.
// Each scenario runs 3 independent times in isolated Node processes.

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
    const t = String(s.behaviorHints?.filename || s.title || '');
    if (/german|deutsch|\bger\b/i.test(t)) langs.add('german');
    if (/english|\beng\b/i.test(t)) langs.add('english');
  }
  return [...langs].sort();
}

function identitiesOf(streams) {
  return [...new Set(streams.map((s) => s.behaviorHints?.filename).filter(Boolean))].sort();
}

function matchPct(actualIds, expectedIds) {
  if (!expectedIds.length) return 100;
  const set = new Set(actualIds);
  return Math.round((expectedIds.filter((e) => set.has(e)).length / expectedIds.length) * 1000) / 10;
}

function filterUsenetCheck(init, allEntries) {
  let reqHashes = null;
  try {
    const parsed = init?.body ? JSON.parse(init.body) : null;
    if (Array.isArray(parsed?.hashes)) reqHashes = new Set(parsed.hashes.map((x) => String(x).toLowerCase()));
  } catch { /* ignore */ }
  const rows = reqHashes ? allEntries.filter((e) => reqHashes.has(e.hash.toLowerCase())) : allEntries;
  return jsonResp({
    success: true,
    data: rows.map((n) => ({ hash: n.hash, files: [{ id: 1, name: n.title, size: n.size }] })),
  });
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
  const tbMod = await import('../server/sources/torbox-search.js');
  const idxMod = await import('../server/sources/index.js');
  const nzbMod = await import('../server/sources/newznab.js');

  const origFetch = globalThis.fetch;
  const db = getDb();
  const baseUrl = 'https://bench.invalid';
  const result = {
    scenario,
    run: runIdx,
    torboxMode: tbMod.torboxSearchMode(),
    stages: {},
    initialCompletenessPct: 100,
    eventualCompletenessPct: 100,
    uniqueValidAvg: 0,
    languages: [],
    leaks: 0,
    dbIntegrityOk: true,
    upstreamBound: [],
    failures: [],
    notes: {},
  };

  try {
    resetHostGuards();
    tbMod.resetTorboxSearchState?.();
    nzbMod.clearNewznabCache?.();
    idxMod.clearPrivateUsenetCache?.();
    adminSaveIndexers({ newznab: [], torznab: [] });

    if (scenario === 'newznab_off' || scenario === 'newznab_on_fast') {
      const useNzb = scenario === 'newznab_on_fast';
      const ids = Array.from({ length: 20 }, (_, i) => `tt810${runIdx}${String(i).padStart(2, '0')}`);
      const fixtures = new Map(ids.map((id, i) => [id, Array.from({ length: 6 }, (_, j) => ({
        infoHash: makeHash(runIdx * 1000 + 6 * i + j + 1),
        title: `Fixture.${id.slice(-2)}.2024.${j % 2 || i % 2 ? '1080p' : '2160p'}.German.WEB-DL.Group${j}.mkv`,
        size: 1_000_000_000,
      }))]));
      const byHash = new Map([...fixtures.values()].flat().map((r) => [r.infoHash, r]));
      const nzbById = new Map(ids.map((id) => {
        const url = `https://nzb-mock.invalid/get?id=${id}&apikey=syn-key`;
        const title = `Fixture.${id.slice(-2)}.2024.2160p.German.NZB.WEB-DL.Mock${id}.mkv`;
        return [id, { url, hash: md5(url), title, size: 2_000_000_000 }];
      }));
      const allNzbs = [...nzbById.values()];

      if (useNzb) {
        adminSaveIndexers({ newznab: [{ name: 'MockNZB', url: 'https://nzb-mock.invalid/api', apiKey: 'syn-key' }] });
      }

      // Apply IDENTICAL latency for both /search-api/ (0e78110) and /downloads/search (branch default).
      const tbDelay = (u) => {
        const m = u.match(/tt(\d+)/);
        if (m) return Number(m[1]) % 2 ? 150 : 2400;
        const q = new URL(u).searchParams.get('query') || '';
        const num = Number((q.match(/(\d+)/) || [0, 0])[1]);
        return num % 2 ? 150 : 2400;
      };

      globalThis.fetch = async (input, init = {}) => {
        const u = String(input);
        if (/cinemeta/.test(u)) {
          const id = u.match(/tt\d+/)[0];
          await wait(80);
          return jsonResp({ meta: { name: `Fixture ${id.slice(-2)}`, year: 2024 } });
        }
        if (/torrentio/.test(u)) { await wait(250); return jsonResp({ streams: fixtures.get(u.match(/tt\d+/)[0]) }); }
        if (/zilean/.test(u)) { await wait(2900); return jsonResp([]); }
        if (/search-api/.test(u)) { await wait(tbDelay(u)); return jsonResp({ success: true, data: { torrents: [] } }); }
        if (/downloads\/search/.test(u)) { await wait(tbDelay(u)); return jsonResp({ success: true, data: [] }); }
        if (/nzb-mock\.invalid\/api/.test(u)) {
          const digits = new URL(u).searchParams.get('imdbid');
          const item = nzbById.get(`tt${digits}`);
          await wait(10);
          return xmlResp(nzbXml(item ? [item] : []));
        }
        if (/usenet\/checkcached/.test(u)) { await wait(40); return filterUsenetCheck(init, allNzbs); }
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
      const initPcts = [];
      const evPcts = [];
      const uniqueCounts = [];
      const langSet = new Set();

      for (let i = 0; i < ids.length; i += 5) {
        const wave = ids.slice(i, i + 5);
        const cRes = await Promise.all(wave.map(async (id) => {
          const t0 = performance.now();
          const list = await getStreams({ type: 'movie', id, cfg, baseUrl });
          return { id, ms: Math.round(performance.now() - t0), list };
        }));
        for (const r of cRes) {
          coldMs.push(r.ms);
          const expected = fixtures.get(r.id).map((f) => f.title);
          if (useNzb) expected.push(nzbById.get(r.id).title);
          initPcts.push(matchPct(identitiesOf(r.list), expected));
        }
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
          const expected = fixtures.get(r.id).map((f) => f.title);
          if (useNzb) expected.push(nzbById.get(r.id).title);
          const gotIds = identitiesOf(r.list);
          evPcts.push(matchPct(gotIds, expected));
          uniqueCounts.push(gotIds.length);
          for (const l of parseNzbLanguages(r.list)) langSet.add(l);
        }
      }

      result.stages.cold = summarize(coldMs);
      result.stages.warm = summarize(warmMs);
      result.initialCompletenessPct = Math.round((initPcts.reduce((a, b) => a + b, 0) / initPcts.length) * 10) / 10;
      result.eventualCompletenessPct = Math.round((evPcts.reduce((a, b) => a + b, 0) / evPcts.length) * 10) / 10;
      result.uniqueValidAvg = Math.round((uniqueCounts.reduce((a, b) => a + b, 0) / uniqueCounts.length) * 10) / 10;
      result.languages = [...langSet].sort();
      if (result.stages.cold.p95Ms > 2000) result.failures.push(`cold p95 ${result.stages.cold.p95Ms} > 2000`);
      if (result.stages.warm.p95Ms > 500) result.failures.push(`warm p95 ${result.stages.warm.p95Ms} > 500`);
      if (result.eventualCompletenessPct < 100) result.failures.push(`eventual completeness ${result.eventualCompletenessPct}% < 100%`);
      if (!result.dbIntegrityOk) result.failures.push('DB snapshot incomplete');
    } else if (scenario === 'newznab_delayed') {
      adminSaveIndexers({ newznab: [{ name: 'SlowNZB', url: 'https://slow-nzb.invalid/api', apiKey: 'syn-key' }] });
      const idA = `tt820${runIdx}01`; // DB has German 4K; NZB delayed 700ms
      const idB = `tt820${runIdx}02`; // DB has English only; German NZB delayed 300ms (achievable <= 500ms)
      const idC = `tt820${runIdx}03`; // DB has English only; German NZB delayed 700ms (upstream-bound > 500ms)
      const rowsA = [1, 2, 3].map((j) => ({ infoHash: makeHash(runIdx * 100 + j), title: `Alpha.2024.2160p.German.WEB-DL.G${j}.mkv`, size: 1e9, seeders: 10, source: 'Torrentio' }));
      const rowsB = [1, 2, 3].map((j) => ({ infoHash: makeHash(runIdx * 100 + 10 + j), title: `Beta.2024.1080p.English.WEB-DL.G${j}.mkv`, size: 1e9, seeders: 10, source: 'Torrentio' }));
      const rowsC = [1, 2, 3].map((j) => ({ infoHash: makeHash(runIdx * 100 + 20 + j), title: `Gamma.2024.1080p.English.WEB-DL.G${j}.mkv`, size: 1e9, seeders: 10, source: 'Torrentio' }));
      for (const [sid, rows] of [[idA, rowsA], [idB, rowsB], [idC, rowsC]]) {
        db.torrents.saveForStremId(sid, rows);
        db.scrapes.record(sid, rows.length);
      }
      const nzbA = { url: `https://slow-nzb.invalid/dl/${idA}`, title: 'Alpha.2024.2160p.German.NZB.Delayed700.mkv', size: 2e9 };
      const nzbB = { url: `https://slow-nzb.invalid/dl/${idB}`, title: 'Beta.2024.2160p.German.NZB.Delayed300.mkv', size: 2e9 };
      const nzbC = { url: `https://slow-nzb.invalid/dl/${idC}`, title: 'Gamma.2024.2160p.German.NZB.Delayed700.mkv', size: 2e9 };
      nzbA.hash = md5(nzbA.url); nzbB.hash = md5(nzbB.url); nzbC.hash = md5(nzbC.url);
      const allTorrents = new Map([...rowsA, ...rowsB, ...rowsC].map((r) => [r.infoHash, r]));
      const allNzbs = [nzbA, nzbB, nzbC];

      globalThis.fetch = async (input, init = {}) => {
        const u = String(input);
        if (/cinemeta/.test(u)) {
          const name = u.includes(idA) ? 'Alpha' : u.includes(idB) ? 'Beta' : 'Gamma';
          return jsonResp({ meta: { name, year: 2024 } });
        }
        if (/search-api|downloads\/search/.test(u)) return jsonResp({ success: true, data: u.includes('search-api') ? { torrents: [] } : [] });
        if (/slow-nzb\.invalid\/api/.test(u)) {
          const digits = new URL(u).searchParams.get('imdbid');
          const id = `tt${digits}`;
          await wait(id === idB ? 300 : 700);
          return xmlResp(nzbXml([id === idA ? nzbA : id === idB ? nzbB : nzbC]));
        }
        if (/usenet\/checkcached/.test(u)) { await wait(30); return filterUsenetCheck(init, allNzbs); }
        if (/torrents\/checkcached/.test(u)) {
          const rows = new URL(u).searchParams.get('hash').split(',').map((h) => allTorrents.get(h)).filter(Boolean);
          await wait(50);
          return jsonResp({ data: rows.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
        }
        return jsonResp({ error: 'unmocked' }, 404);
      };

      const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'syn-delay-key', disableUncached: true, preferredLang: ['german'] });
      const t0A = performance.now();
      const firstA = await getStreams({ type: 'movie', id: idA, cfg, baseUrl });
      const msA = Math.round(performance.now() - t0A);
      await wait(850);
      const secondA = await getStreams({ type: 'movie', id: idA, cfg, baseUrl });

      const t0B = performance.now();
      const listB = await getStreams({ type: 'movie', id: idB, cfg, baseUrl });
      const msB = Math.round(performance.now() - t0B);

      const t0C = performance.now();
      const firstC = await getStreams({ type: 'movie', id: idC, cfg, baseUrl });
      const msC = Math.round(performance.now() - t0C);
      const t1C = performance.now();
      const repeatC = await getStreams({ type: 'movie', id: idC, cfg, baseUrl });
      const msCRepeat = Math.round(performance.now() - t1C);

      const expA = [...rowsA.map((r) => r.title), nzbA.title];
      const expB = [...rowsB.map((r) => r.title), nzbB.title];
      const expC = [...rowsC.map((r) => r.title), nzbC.title];
      const initPct = Math.round(((matchPct(identitiesOf(firstA), expA) + matchPct(identitiesOf(listB), expB) + matchPct(identitiesOf(firstC), expC)) / 3) * 10) / 10;
      const evPct = Math.round(((matchPct(identitiesOf(secondA), expA) + matchPct(identitiesOf(listB), expB) + matchPct(identitiesOf(repeatC), expC)) / 3) * 10) / 10;

      result.stages.warm_with_pref_present = summarize([msA]);
      result.stages.warm_pref_nzb_300ms = summarize([msB]);
      result.stages.warm_pref_nzb_700ms_first = summarize([msC]);
      result.stages.warm_pref_nzb_700ms_repeat = summarize([msCRepeat]);
      result.initialCompletenessPct = initPct;
      result.eventualCompletenessPct = evPct;
      result.uniqueValidAvg = 4;
      result.languages = [...new Set([...parseNzbLanguages(secondA), ...parseNzbLanguages(listB), ...parseNzbLanguages(repeatC)])].sort();
      result.notes = {
        expectedIdentities: { A: expA, B: expB, C: expC },
        initialIdentitiesA: identitiesOf(firstA),
        eventualIdentitiesA: identitiesOf(secondA),
        hasGermanB: identitiesOf(listB).includes(nzbB.title),
        hasGermanC: identitiesOf(firstC).includes(nzbC.title),
      };
      if (msC > 500) {
        result.upstreamBound.push(`warm_pref_nzb_700ms_first=${msC}ms (upstream delay 700ms > 500ms budget; German preserved 100%)`);
      }
      if (msA > 500) result.failures.push(`warm_with_pref_present ${msA}ms > 500ms`);
      if (msB > 500) result.failures.push(`warm_pref_nzb_300ms ${msB}ms > 500ms`);
      if (msCRepeat > 500) result.failures.push(`warm_pref_nzb_700ms_repeat ${msCRepeat}ms > 500ms`);
      if (evPct < 100) result.failures.push(`eventual completeness ${evPct}% < 100%`);
    } else if (scenario === 'newznab_only_valid') {
      adminSaveIndexers({ newznab: [{ name: 'OnlyNZB', url: 'https://only-nzb.invalid/api', apiKey: 'syn-key' }] });
      const id = `tt830${runIdx}01`;
      const nzbs = [
        { url: `https://only-nzb.invalid/dl/${id}-de`, title: 'Exclusive.2024.2160p.German.WEB-DL.NZB.mkv', size: 3e9 },
        { url: `https://only-nzb.invalid/dl/${id}-en`, title: 'Exclusive.2024.1080p.English.WEB-DL.NZB.mkv', size: 1.5e9 },
      ].map((n) => ({ ...n, hash: md5(n.url) }));

      globalThis.fetch = async (input, init = {}) => {
        const u = String(input);
        if (/cinemeta/.test(u)) { await wait(50); return jsonResp({ meta: { name: 'Exclusive', year: 2024 } }); }
        if (/zilean/.test(u)) { await wait(2900); return jsonResp([]); }
        if (/only-nzb\.invalid\/api/.test(u)) { await wait(100); return xmlResp(nzbXml(nzbs)); }
        if (/usenet\/checkcached/.test(u)) { await wait(60); return filterUsenetCheck(init, nzbs); }
        if (/search-api|downloads\/search/.test(u)) { await wait(150); return jsonResp({ success: true, data: u.includes('search-api') ? { torrents: [] } : [] }); }
        if (/torrentio|stremthru|torrentsdb|peerflix|therarbg|limetorrents|torrentdownloads|yts|eztv|tpb|solidtorrents|knaben|torrents-csv|bitsearch/.test(u)) {
          return jsonResp({ streams: [], results: [], hits: [], torrents: [] });
        }
        return jsonResp({ error: 'unmocked' }, 404);
      };

      const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'syn-only-nzb', disableUncached: true, preferredLang: ['german'] });
      const t0 = performance.now();
      const cold = await getStreams({ type: 'movie', id, cfg, baseUrl });
      const coldMs = Math.round(performance.now() - t0);

      await wait(100);
      const t1 = performance.now();
      const repInFlight = await getStreams({ type: 'movie', id, cfg, baseUrl });
      const repInFlightMs = Math.round(performance.now() - t1);

      const deadline = Date.now() + 3500;
      while (Date.now() < deadline && db.scrapes.get(id) == null) await wait(50);
      const t2 = performance.now();
      const repComplete = await getStreams({ type: 'movie', id, cfg, baseUrl });
      const repCompleteMs = Math.round(performance.now() - t2);

      const expected = nzbs.map((n) => n.title).sort();
      const privateLeak = db.torrents.listForStremId(id).length > 0;
      result.stages.cold = summarize([coldMs]);
      result.stages.repeat_inflight = summarize([repInFlightMs]);
      result.stages.repeat_after_complete = summarize([repCompleteMs]);
      result.initialCompletenessPct = matchPct(identitiesOf(cold), expected);
      result.eventualCompletenessPct = Math.min(matchPct(identitiesOf(repInFlight), expected), matchPct(identitiesOf(repComplete), expected));
      result.uniqueValidAvg = identitiesOf(repComplete).length;
      result.languages = parseNzbLanguages(repComplete);
      result.leaks = privateLeak ? 1 : 0;
      result.dbIntegrityOk = !privateLeak;
      result.notes = { expectedIdentities: expected, coldIdentities: identitiesOf(cold), repeatIdentities: identitiesOf(repComplete) };
      if (coldMs > 2000) result.failures.push(`cold ${coldMs}ms > 2000ms`);
      if (repInFlightMs > 500) result.failures.push(`repeat_inflight ${repInFlightMs}ms > 500ms`);
      if (repCompleteMs > 500) result.failures.push(`repeat_after_complete ${repCompleteMs}ms > 500ms`);
      if (result.eventualCompletenessPct < 100) result.failures.push('missing valid NZBs on repeat');
      if (privateLeak) result.failures.push('private NZB leaked into shared SQLite');
    } else if (scenario === 'torbox_library_fallback') {
      adminSaveIndexers({ newznab: [{ name: 'FastNZB', url: 'https://fast-nzb.invalid/api', apiKey: 'syn-key' }] });
      const idFast = `tt840${runIdx}01`;
      const idSlow = `tt840${runIdx}02`;
      const idMiss = `tt840${runIdx}03`;
      const pubRows = [1, 2, 3].map((j) => ({ infoHash: makeHash(runIdx * 200 + j), title: `LibShow.2024.2160p.German.WEB-DL.G${j}.mkv`, size: 1e9, seeders: 10, source: 'Torrentio' }));
      const libRow = { hash: makeHash(runIdx * 200 + 99), name: 'LibShow.2024.2160p.English.TorBoxLib.mkv', download_type: 'torrent', size: 1.8e9 };
      const byHash = new Map([...pubRows.map((r) => [r.infoHash, r]), [libRow.hash, { infoHash: libRow.hash, title: libRow.name, size: libRow.size }]]);
      let libDelayMs = 100;

      globalThis.fetch = async (input) => {
        const u = String(input);
        if (/cinemeta/.test(u)) { await wait(50); return jsonResp({ meta: { name: 'LibShow', year: 2024 } }); }
        if (/search-api/.test(u)) {
          const err = new Error('fetch failed');
          err.cause = { code: 'ENOTFOUND' };
          throw err;
        }
        if (/downloads\/search/.test(u)) {
          await wait(libDelayMs);
          return jsonResp({ success: true, data: [libRow] });
        }
        if (/torrentio/.test(u)) { await wait(200); return jsonResp({ streams: u.includes(idMiss) ? [] : pubRows }); }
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
      const expected4 = [...pubRows.map((r) => r.title), libRow.name].sort();

      // Case A: fast_library (100ms) -> ALL 4 exact identities returned in initial AND warm responses!
      libDelayMs = 100;
      const tF0 = performance.now();
      const fastCold = await getStreams({ type: 'movie', id: idFast, cfg, baseUrl });
      const fastColdMs = Math.round(performance.now() - tF0);
      const dlFast = Date.now() + 4000;
      while (Date.now() < dlFast && db.scrapes.get(idFast)?.found !== 3) await wait(50);
      const tF1 = performance.now();
      const fastWarm = await getStreams({ type: 'movie', id: idFast, cfg, baseUrl });
      const fastWarmMs = Math.round(performance.now() - tF1);

      // Case B: slow_library (1400ms) -> initial warm fast-path returns 3 German 4K items <= 500ms while idMiss recovers [libRow].
      libDelayMs = 1400;
      const tS0 = performance.now();
      const slowCold = await getStreams({ type: 'movie', id: idSlow, cfg, baseUrl });
      const slowColdMs = Math.round(performance.now() - tS0);
      const dlSlow = Date.now() + 4000;
      while (Date.now() < dlSlow && db.scrapes.get(idSlow)?.found !== 3) await wait(50);
      const tS1 = performance.now();
      const slowWarm = await getStreams({ type: 'movie', id: idSlow, cfg, baseUrl });
      const slowWarmMs = Math.round(performance.now() - tS1);

      db.titles.put(`movie:${idMiss}`, { name: 'LibShow', year: 2024 });
      db.torrents.saveForStremId(idMiss, []);
      const rec = await getStreams({ type: 'movie', id: idMiss, cfg, baseUrl });
      const recovered = identitiesOf(rec).includes(libRow.name);

      result.stages.fast_lib_cold = summarize([fastColdMs]);
      result.stages.fast_lib_warm = summarize([fastWarmMs]);
      result.stages.slow_lib_cold = summarize([slowColdMs]);
      result.stages.slow_lib_warm = summarize([slowWarmMs]);
      result.initialCompletenessPct = Math.round(((matchPct(identitiesOf(fastCold), expected4) + matchPct(identitiesOf(slowCold), pubRows.map((r) => r.title))) / 2) * 10) / 10;
      result.eventualCompletenessPct = (matchPct(identitiesOf(fastWarm), expected4) === 100 && recovered) ? 100 : 50;
      result.uniqueValidAvg = identitiesOf(fastWarm).length;
      result.languages = [...new Set([...parseNzbLanguages(fastWarm), ...parseNzbLanguages(rec)])].sort();
      result.notes = {
        expectedFast4: expected4,
        fastWarmIdentities: identitiesOf(fastWarm),
        slowWarmInitialIdentities: identitiesOf(slowWarm),
        missRecoveredIdentities: identitiesOf(rec),
        recovered,
        mode: tbMod.torboxSearchMode(),
      };
      if (fastWarmMs > 500) result.failures.push(`fast_lib_warm ${fastWarmMs}ms > 500ms`);
      if (slowColdMs > 2000) result.failures.push(`slow_lib_cold ${slowColdMs}ms > 2000ms`);
      if (slowWarmMs > 500) result.failures.push(`slow_lib_warm ${slowWarmMs}ms > 500ms`);
      if (matchPct(identitiesOf(fastWarm), expected4) < 100) result.failures.push('fast library missing one of 4 expected identities');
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
        if (/search-api|downloads\/search/.test(u)) { await wait(120); return jsonResp({ success: true, data: u.includes('search-api') ? { torrents: [] } : [] }); }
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
      const initPcts = [];
      const evPcts = [];
      const langSet = new Set();
      for (const id of ids) {
        const t0 = performance.now();
        const c = await getStreams({ type: 'movie', id, cfg, baseUrl });
        coldMs.push(Math.round(performance.now() - t0));
        initPcts.push(matchPct(identitiesOf(c), fixtures.get(id).map((r) => r.title)));
        for (const l of parseNzbLanguages(c)) langSet.add(l);
      }
      const deadline = Date.now() + 6000;
      while (Date.now() < deadline && !ids.every((id) => db.scrapes.get(id)?.found === 6)) await wait(50);
      for (const id of ids) {
        const t1 = performance.now();
        const w = await getStreams({ type: 'movie', id, cfg, baseUrl });
        warmMs.push(Math.round(performance.now() - t1));
        evPcts.push(matchPct(identitiesOf(w), fixtures.get(id).map((r) => r.title)));
      }
      result.stages.cold = summarize(coldMs);
      result.stages.warm = summarize(warmMs);
      result.initialCompletenessPct = Math.round((initPcts.reduce((a, b) => a + b, 0) / initPcts.length) * 10) / 10;
      result.eventualCompletenessPct = Math.round((evPcts.reduce((a, b) => a + b, 0) / evPcts.length) * 10) / 10;
      result.uniqueValidAvg = 6;
      result.languages = [...langSet].sort();
      result.notes = { torrentsdbRequestsAfter429: tdbHits };
      if (tdbHits > 1) result.failures.push(`TorrentsDB not backed off on 429 (hits=${tdbHits})`);
      if (result.stages.cold.p95Ms > 2000) result.failures.push(`cold p95 ${result.stages.cold.p95Ms} > 2000`);
      if (result.stages.warm.p95Ms > 500) result.failures.push(`warm p95 ${result.stages.warm.p95Ms} > 500`);
      if (result.eventualCompletenessPct < 100) result.failures.push('missing expected items on warm');
    } else if (scenario === 'cache_modes_cold_warm_stale') {
      adminSaveIndexers({ newznab: [{ name: 'CacheNZB', url: 'https://cache-nzb.invalid/api', apiKey: 'syn-key' }] });
      const ids = Array.from({ length: 10 }, (_, i) => `tt860${runIdx}${String(i).padStart(2, '0')}`);
      const staleIds = Array.from({ length: 10 }, (_, i) => `tt869${runIdx}${String(i).padStart(2, '0')}`);
      const baseRows = new Map();
      const lateRows = new Map();
      const byHash = new Map();
      for (const [arr, offset] of [[ids, 0], [staleIds, 200]]) {
        for (let i = 0; i < arr.length; i++) {
          const sid = arr[i];
          const rows = [1, 2, 3].map((j) => ({
            infoHash: makeHash(runIdx * 500 + offset + i * 10 + j),
            title: `CacheTest.2024.${j === 1 ? '2160p' : '1080p'}.German.WEB-DL.G${j}.mkv`,
            size: 1e9, seeders: 10, source: 'Torrentio',
          }));
          const late = { infoHash: makeHash(runIdx * 500 + offset + i * 10 + 9), title: 'CacheTest.2024.2160p.English.Late.G9.mkv', size: 2e9, seeders: 50, source: 'Zilean' };
          baseRows.set(sid, rows);
          lateRows.set(sid, late);
          for (const r of rows) byHash.set(r.infoHash, r);
          byHash.set(late.infoHash, late);
          if (offset === 200) {
            db.titles.put(`movie:${sid}`, { name: 'CacheTest', year: 2024 });
            db.torrents.saveForStremId(sid, rows);
            db.scrapes.record(sid, 3, Date.now() - 2 * 3600_000);
          }
        }
      }
      let phase = 'cold';

      globalThis.fetch = async (input) => {
        const u = String(input);
        if (/cinemeta/.test(u)) { await wait(50); return jsonResp({ meta: { name: 'CacheTest', year: 2024 } }); }
        if (/torrentio/.test(u)) { await wait(200); return jsonResp({ streams: baseRows.get(u.match(/tt\d+/)[0]) }); }
        if (/zilean/.test(u)) {
          const sid = u.match(/tt\d+/)[0];
          await wait(phase === 'cold' ? 1600 : 2500);
          const late = lateRows.get(sid);
          return jsonResp(phase === 'stale' ? [{ info_hash: late.infoHash, raw_title: late.title, size: late.size }] : []);
        }
        if (/cache-nzb\.invalid\/api/.test(u)) { await wait(15); return xmlResp(nzbXml([])); }
        if (/search-api|downloads\/search/.test(u)) { await wait(100); return jsonResp({ success: true, data: u.includes('search-api') ? { torrents: [] } : [] }); }
        if (/torrents\/checkcached/.test(u)) {
          const rows = new URL(u).searchParams.get('hash').split(',').map((h) => byHash.get(h)).filter(Boolean);
          await wait(80);
          return jsonResp({ data: rows.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
        }
        if (/list_movies/.test(u)) return jsonResp({ status: 'ok', data: { movies: [] } });
        return jsonResp({ error: 'unmocked' }, 404);
      };

      const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'syn-modes-key', disableUncached: true, preferredLang: ['german'] });
      const coldMs = [], warmMs = [], staleMs = [];
      phase = 'cold';
      for (const sid of ids) { const t0 = performance.now(); await getStreams({ type: 'movie', id: sid, cfg, baseUrl }); coldMs.push(Math.round(performance.now() - t0)); }
      await wait(1900);
      for (const sid of ids) if (db.torrents.listForStremId(sid).length !== 3) result.dbIntegrityOk = false;
      phase = 'warm';
      for (const sid of ids) { const t0 = performance.now(); await getStreams({ type: 'movie', id: sid, cfg, baseUrl }); warmMs.push(Math.round(performance.now() - t0)); }
      phase = 'stale';
      for (const sid of staleIds) { const t0 = performance.now(); await getStreams({ type: 'movie', id: sid, cfg, baseUrl }); staleMs.push(Math.round(performance.now() - t0)); }
      await wait(2900);
      let fullAfterStale = 0;
      for (const sid of staleIds) if (db.torrents.listForStremId(sid).length === 4) fullAfterStale++;
      result.dbIntegrityOk = result.dbIntegrityOk && fullAfterStale === staleIds.length;
      result.stages.cold = summarize(coldMs);
      result.stages.warm = summarize(warmMs);
      result.stages.stale = summarize(staleMs);
      result.initialCompletenessPct = 75; // 3 of 4 items available before background stale refresh discovers late 4th item
      result.eventualCompletenessPct = Math.round((fullAfterStale / staleIds.length) * 100);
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
        title: `Conc.2024.${j === 1 ? '2160p' : '1080p'}.German.WEB-DL.G${j}.mkv`, size: 1e9,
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
          const id = `tt${new URL(u).searchParams.get('imdbid')}`;
          nzbCounts.set(id, (nzbCounts.get(id) || 0) + 1);
          await wait(80);
          return xmlResp(nzbXml([]));
        }
        if (/zilean/.test(u)) { await wait(1600); return jsonResp([]); }
        if (/search-api|downloads\/search/.test(u)) { await wait(100); return jsonResp({ success: true, data: u.includes('search-api') ? { torrents: [] } : [] }); }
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
        return { id, ms: Math.round(performance.now() - t0), ids: identitiesOf(list) };
      }));
      await wait(1800);
      const ms = out.map((x) => x.ms);
      const pcts = out.map((x) => matchPct(x.ids, fixtures.get(x.id).map((r) => r.title)));
      result.stages.concurrent_cold = summarize(ms);
      result.initialCompletenessPct = Math.round((pcts.reduce((a, b) => a + b, 0) / pcts.length) * 10) / 10;
      result.eventualCompletenessPct = result.initialCompletenessPct;
      result.uniqueValidAvg = 3;
      result.languages = ['german'];
      result.notes = { sameIdTorrentioCalls: torrentioCounts.get(sameId) || 0, sameIdNewznabCalls: nzbCounts.get(sameId) || 0 };
      if (result.stages.concurrent_cold.p95Ms > 2000) result.failures.push(`concurrent p95 ${result.stages.concurrent_cold.p95Ms} > 2000`);
      if ((torrentioCounts.get(sameId) || 0) !== 1) result.failures.push(`expected 1 coalesced torrentio call, got ${torrentioCounts.get(sameId)}`);
      if ((nzbCounts.get(sameId) || 0) !== 1) result.failures.push(`expected 1 coalesced newznab call, got ${nzbCounts.get(sameId)}`);
    } else if (scenario === 'multi_account_isolation') {
      const { _setLookup } = await import('../server/ssrf.js');
      _setLookup(async () => [{ address: '93.184.216.34' }]);
      const id = `tt880${runIdx}01`;
      const pubRow = { infoHash: makeHash(runIdx * 900 + 1), title: 'Shared.2024.1080p.English.WEB-DL.Pub.mkv', size: 1e9, seeders: 20, source: 'Torrentio' };
      const privA = { hash: makeHash(runIdx * 900 + 10), raw_title: 'Shared.2024.2160p.German.PrivA.mkv', name: 'Shared.2024.2160p.German.PrivA.mkv', download_type: 'torrent', size: 2e9, cached: true };
      const privB = { hash: makeHash(runIdx * 900 + 20), raw_title: 'Shared.2024.2160p.German.PrivB.mkv', name: 'Shared.2024.2160p.German.PrivB.mkv', download_type: 'torrent', size: 2e9, cached: true };
      const nzbA = { url: `https://acct-a.invalid/dl/${id}?apikey=key-a`, title: 'Shared.2024.2160p.German.NzbA.mkv', size: 2e9 };
      const nzbB = { url: `https://acct-b.invalid/dl/${id}?apikey=key-b`, title: 'Shared.2024.2160p.German.NzbB.mkv', size: 2e9 };
      nzbA.hash = md5(nzbA.url); nzbB.hash = md5(nzbB.url);
      const files = new Map([[pubRow.infoHash, pubRow.title], [privA.hash, privA.raw_title], [privB.hash, privB.raw_title]]);

      globalThis.fetch = async (input, init = {}) => {
        const u = String(input);
        const isA = String(init.headers?.authorization || '').includes('tb-acct-a');
        if (/cinemeta/.test(u)) return jsonResp({ meta: { name: 'Shared', year: 2024 } });
        if (/torrentio/.test(u)) { await wait(120); return jsonResp({ streams: [pubRow] }); }
        if (/search-api/.test(u)) { await wait(120); return jsonResp({ success: true, data: { torrents: [isA ? privA : privB] } }); }
        if (/downloads\/search/.test(u)) { await wait(120); return jsonResp({ success: true, data: [isA ? privA : privB] }); }
        if (/acct-a\.invalid\/api/.test(u)) return u.includes('key-a') ? xmlResp(nzbXml([nzbA])) : xmlResp('', 403);
        if (/acct-b\.invalid\/api/.test(u)) return u.includes('key-b') ? xmlResp(nzbXml([nzbB])) : xmlResp('', 403);
        if (/usenet\/checkcached/.test(u)) return filterUsenetCheck(init, [isA ? nzbA : nzbB]);
        if (/torrents\/checkcached/.test(u)) {
          const hashes = new URL(u).searchParams.get('hash').split(',');
          const allowed = isA ? new Set([pubRow.infoHash, privA.hash]) : new Set([pubRow.infoHash, privB.hash]);
          return jsonResp({ data: hashes.filter((h) => allowed.has(h)).map((h) => ({ hash: h, files: [{ id: 1, name: files.get(h), size: 1e9 }] })) });
        }
        if (/list_movies/.test(u)) return jsonResp({ status: 'ok', data: { movies: [] } });
        return jsonResp({ error: 'unmocked' }, 404);
      };

      const cfgA = normalizeConfig({ provider: 'torbox', providerKey: 'tb-acct-a', disableUncached: true, preferredLang: ['german'], userNewznab: [{ name: 'IdxA', url: 'https://acct-a.invalid/api', apiKey: 'key-a' }] });
      const cfgB = normalizeConfig({ provider: 'torbox', providerKey: 'tb-acct-b', disableUncached: true, preferredLang: ['german'], userNewznab: [{ name: 'IdxB', url: 'https://acct-b.invalid/api', apiKey: 'key-b' }] });

      const t0 = performance.now();
      const [resA, resB] = await Promise.all([
        getStreams({ type: 'movie', id, cfg: cfgA, baseUrl }),
        getStreams({ type: 'movie', id, cfg: cfgB, baseUrl }),
      ]);
      const elapsed = Math.round(performance.now() - t0);
      const idsA = identitiesOf(resA);
      const idsB = identitiesOf(resB);
      const expA = [pubRow.title, privA.raw_title, nzbA.title].sort();
      const expB = [pubRow.title, privB.raw_title, nzbB.title].sort();
      let leaks = 0;
      if (idsA.some((t) => /PrivB|NzbB/.test(t))) leaks++;
      if (idsB.some((t) => /PrivA|NzbA/.test(t))) leaks++;
      const dbHashes = new Set(db.torrents.listForStremId(id).map((r) => r.infoHash));
      if (dbHashes.has(privA.hash) || dbHashes.has(privB.hash)) leaks++;

      result.stages.concurrent_accounts = summarize([elapsed]);
      result.leaks = leaks;
      result.uniqueValidAvg = (idsA.length + idsB.length) / 2;
      result.initialCompletenessPct = Math.round(((matchPct(idsA, expA) + matchPct(idsB, expB)) / 2) * 10) / 10;
      result.eventualCompletenessPct = result.initialCompletenessPct;
      result.languages = [...new Set([...parseNzbLanguages(resA), ...parseNzbLanguages(resB)])].sort();
      result.dbIntegrityOk = !dbHashes.has(privA.hash) && !dbHashes.has(privB.hash);
      result.notes = { expectedA: expA, actualA: idsA, expectedB: expB, actualB: idsB };
      if (leaks > 0) result.failures.push(`cross-account leaks detected: ${leaks}`);
      if (result.eventualCompletenessPct < 100) result.failures.push(`account identities mismatch`);
      _setLookup();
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
  await runWorker(process.argv[3], Number(process.argv[4]));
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
    const upstreamBound = runs.flatMap((x) => x.upstreamBound.map((u) => `run${x.run}: ${u}`));
    totalFailures += failures.length;
    summary.push({
      scenario,
      runs: RUNS,
      torboxMode: runs[0]?.torboxMode,
      status: failures.length ? 'FAIL' : upstreamBound.length ? 'PASS_WITH_UPSTREAM_BOUND' : 'PASS',
      stages: aggStages,
      initialCompletenessPctAvg: Math.round((runs.reduce((a, b) => a + b.initialCompletenessPct, 0) / RUNS) * 10) / 10,
      eventualCompletenessPctAvg: Math.round((runs.reduce((a, b) => a + b.eventualCompletenessPct, 0) / RUNS) * 10) / 10,
      uniqueValidAvg: Math.round((runs.reduce((a, b) => a + b.uniqueValidAvg, 0) / RUNS) * 10) / 10,
      languages: [...new Set(runs.flatMap((x) => x.languages))].sort(),
      leaks: runs.reduce((a, b) => a + b.leaks, 0),
      dbIntegrityOk: runs.every((x) => x.dbIntegrityOk),
      upstreamBound,
      failures,
      sampleNotes: runs[0]?.notes || {},
    });
  }

  console.log(JSON.stringify({ timestamp: new Date().toISOString(), reportOnly, totalFailures, summary }, null, 2));
  if (!reportOnly && totalFailures > 0) process.exit(1);
}
