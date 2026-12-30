// Comprehensive 9-scenario synthetic benchmark matrix for SimpleTV.
// Strictly mocks EVERY active public source host (no silent catch-all 404).
// Uses stable identifiers (infoHash / nzbHash extracted from stream URLs) and
// computes EVERY completeness/count/language metric dynamically from real results.
//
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

function avg(arr) {
  if (!arr.length) return 0;
  return Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10;
}

function md5(str) {
  return crypto.createHash('md5').update(str).digest('hex');
}

function makeHash(n) {
  return n.toString(16).padStart(40, '0');
}

function emptyRss() {
  return '<?xml version="1.0"?><rss version="2.0"><channel></channel></rss>';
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

function parseStreamLanguages(list) {
  const langs = new Set();
  for (const s of list) {
    const t = String(s.behaviorHints?.filename || s.title || '');
    if (/german|deutsch|\bger\b/i.test(t)) langs.add('german');
    if (/english|\beng\b/i.test(t)) langs.add('english');
    if (/hindi|\bhin\b/i.test(t)) langs.add('hindi');
    if (/urdu|\burd\b/i.test(t)) langs.add('urdu');
  }
  return [...langs].sort();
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

// Strict allowlist responder for unused public source hosts (anything else fails the run).
function handlePublicEmptyOrFail(u, unexpectedUrls) {
  const host = new URL(u).hostname;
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
}

async function runWorker(scenario, runIdx) {
  process.env.DB_PATH = ':memory:';
  process.env.NODE_ENV = 'test';
  delete process.env.TORBOX_SEARCH_MODE;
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
  const result = {
    scenario,
    run: runIdx,
    torboxMode: tbMod.torboxSearchMode(),
    stages: {},
    initialCompletenessPct: 0,
    eventualCompletenessPct: 0,
    uniqueValidAvg: 0,
    languages: [],
    leaks: 0,
    unexpectedRequests: 0,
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
    idxMod.clearPrivateLibraryCache?.();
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

      const tbDelay = (u) => {
        const q = new URL(u).searchParams.get('query') || '';
        const num = Number((q.match(/(\d+)/) || [0, 0])[1]);
        return num % 2 ? 150 : 2400;
      };

      globalThis.fetch = async (input, init = {}) => {
        const u = String(input);
        const parsed = new URL(u);
        if (parsed.hostname === 'v3-cinemeta.strem.io') {
          const id = parsed.pathname.match(/tt\d+/)[0];
          await wait(80);
          return jsonResp({ meta: { name: `Fixture ${id.slice(-2)}`, year: 2024 } });
        }
        if (parsed.hostname === 'torrentio.strem.fun') {
          await wait(250);
          return jsonResp({ streams: fixtures.get(parsed.pathname.match(/tt\d+/)[0]) || [] });
        }
        if (parsed.hostname === 'zileanfortheweebs.midnightignite.me') { await wait(2900); return jsonResp([]); }
        if (parsed.hostname === 'api.torbox.app' && parsed.pathname === '/v1/api/downloads/search') {
          await wait(tbDelay(u));
          return jsonResp({ success: true, data: [] });
        }
        if (parsed.hostname === 'nzb-mock.invalid' && parsed.pathname === '/api') {
          if (!useNzb) { unexpectedUrls.push(u); return xmlResp(emptyRss(), 500); }
          const digits = parsed.searchParams.get('imdbid');
          const item = nzbById.get(`tt${digits}`);
          await wait(10);
          return xmlResp(nzbXml(item ? [item] : []));
        }
        if (parsed.hostname === 'api.torbox.app' && parsed.pathname === '/v1/api/usenet/checkcached') {
          await wait(40);
          return filterUsenetCheck(init, allNzbs);
        }
        if (parsed.hostname === 'api.torbox.app' && parsed.pathname === '/v1/api/torrents/checkcached') {
          const rows = parsed.searchParams.get('hash').split(',').map((h) => byHash.get(h)).filter(Boolean);
          await wait(120);
          return jsonResp({ data: rows.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
        }
        return handlePublicEmptyOrFail(u, unexpectedUrls);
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
          const expected = fixtures.get(r.id).map((f) => f.infoHash);
          if (useNzb) expected.push(nzbById.get(r.id).hash);
          initPcts.push(matchPct(stableIdsOf(r.list), expected));
        }
        const waveDeadline = Date.now() + 15_000;
        while (Date.now() < waveDeadline && !wave.every((id) => db.scrapes.get(id)?.found === 6)) {
          await wait(50);
        }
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
          const expected = fixtures.get(r.id).map((f) => f.infoHash);
          if (useNzb) expected.push(nzbById.get(r.id).hash);
          const gotIds = stableIdsOf(r.list);
          evPcts.push(matchPct(gotIds, expected));
          uniqueCounts.push(gotIds.length);
          for (const l of parseStreamLanguages(r.list)) langSet.add(l);
        }
      }

      result.stages.cold = summarize(coldMs);
      result.stages.warm = summarize(warmMs);
      result.initialCompletenessPct = avg(initPcts);
      result.eventualCompletenessPct = avg(evPcts);
      result.uniqueValidAvg = avg(uniqueCounts);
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
        const parsed = new URL(u);
        if (parsed.hostname === 'v3-cinemeta.strem.io') {
          const name = u.includes(idA) ? 'Alpha' : u.includes(idB) ? 'Beta' : 'Gamma';
          return jsonResp({ meta: { name, year: 2024 } });
        }
        if (parsed.hostname === 'api.torbox.app' && parsed.pathname === '/v1/api/downloads/search') {
          return jsonResp({ success: true, data: [] });
        }
        if (parsed.hostname === 'slow-nzb.invalid' && parsed.pathname === '/api') {
          const digits = parsed.searchParams.get('imdbid');
          const id = `tt${digits}`;
          await wait(id === idB ? 300 : 700);
          return xmlResp(nzbXml([id === idA ? nzbA : id === idB ? nzbB : nzbC]));
        }
        if (parsed.hostname === 'api.torbox.app' && parsed.pathname === '/v1/api/usenet/checkcached') {
          await wait(30);
          return filterUsenetCheck(init, allNzbs);
        }
        if (parsed.hostname === 'api.torbox.app' && parsed.pathname === '/v1/api/torrents/checkcached') {
          const rows = parsed.searchParams.get('hash').split(',').map((h) => allTorrents.get(h)).filter(Boolean);
          await wait(50);
          return jsonResp({ data: rows.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
        }
        return handlePublicEmptyOrFail(u, unexpectedUrls);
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

      const expA = [...rowsA.map((r) => r.infoHash), nzbA.hash].sort();
      const expB = [...rowsB.map((r) => r.infoHash), nzbB.hash].sort();
      const expC = [...rowsC.map((r) => r.infoHash), nzbC.hash].sort();
      const initPct = avg([matchPct(stableIdsOf(firstA), expA), matchPct(stableIdsOf(listB), expB), matchPct(stableIdsOf(firstC), expC)]);
      const evPct = avg([matchPct(stableIdsOf(secondA), expA), matchPct(stableIdsOf(listB), expB), matchPct(stableIdsOf(repeatC), expC)]);

      result.stages.warm_with_pref_present = summarize([msA]);
      result.stages.warm_pref_nzb_300ms = summarize([msB]);
      result.stages.warm_pref_nzb_700ms_first = summarize([msC]);
      result.stages.warm_pref_nzb_700ms_repeat = summarize([msCRepeat]);
      result.initialCompletenessPct = initPct;
      result.eventualCompletenessPct = evPct;
      result.uniqueValidAvg = avg([stableIdsOf(secondA).length, stableIdsOf(listB).length, stableIdsOf(repeatC).length]);
      result.languages = [...new Set([...parseStreamLanguages(secondA), ...parseStreamLanguages(listB), ...parseStreamLanguages(repeatC)])].sort();
      result.notes = {
        expectedIds: { A: expA, B: expB, C: expC },
        initialIdsA: stableIdsOf(firstA),
        eventualIdsA: stableIdsOf(secondA),
        hasGermanB: stableIdsOf(listB).includes(nzbB.hash),
        hasGermanC: stableIdsOf(firstC).includes(nzbC.hash),
      };
      if (msC > 500) {
        result.upstreamBound.push(`warm_pref_nzb_700ms_first=${msC}ms (upstream delay 700ms > 500ms budget; German preserved)`);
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
        const parsed = new URL(u);
        if (parsed.hostname === 'v3-cinemeta.strem.io') { await wait(50); return jsonResp({ meta: { name: 'Exclusive', year: 2024 } }); }
        if (parsed.hostname === 'zileanfortheweebs.midnightignite.me') { await wait(2900); return jsonResp([]); }
        if (parsed.hostname === 'torrentio.strem.fun') return jsonResp({ streams: [] });
        if (parsed.hostname === 'only-nzb.invalid' && parsed.pathname === '/api') { await wait(100); return xmlResp(nzbXml(nzbs)); }
        if (parsed.hostname === 'api.torbox.app' && parsed.pathname === '/v1/api/usenet/checkcached') { await wait(60); return filterUsenetCheck(init, nzbs); }
        if (parsed.hostname === 'api.torbox.app' && parsed.pathname === '/v1/api/downloads/search') { await wait(150); return jsonResp({ success: true, data: [] }); }
        return handlePublicEmptyOrFail(u, unexpectedUrls);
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
      const repeatMs = [];
      const repeatPcts = [];
      let lastRepeat = [];
      const expected = nzbs.map((n) => n.hash).sort();
      for (let i = 0; i < 20; i++) {
        const t2 = performance.now();
        lastRepeat = await getStreams({ type: 'movie', id, cfg, baseUrl });
        repeatMs.push(Math.round(performance.now() - t2));
        repeatPcts.push(matchPct(stableIdsOf(lastRepeat), expected));
      }

      const privateLeak = db.torrents.listForStremId(id).length > 0;
      result.stages.cold = summarize([coldMs]);
      result.stages.repeat_inflight = summarize([repInFlightMs]);
      result.stages.repeat_after_complete = summarize(repeatMs);
      result.initialCompletenessPct = matchPct(stableIdsOf(cold), expected);
      result.eventualCompletenessPct = Math.min(matchPct(stableIdsOf(repInFlight), expected), avg(repeatPcts));
      result.uniqueValidAvg = stableIdsOf(lastRepeat).length;
      result.languages = parseStreamLanguages(lastRepeat);
      result.leaks = privateLeak ? 1 : 0;
      result.dbIntegrityOk = !privateLeak;
      result.notes = { expectedIds: expected, coldIds: stableIdsOf(cold), repeatIds: stableIdsOf(lastRepeat) };
      if (coldMs > 2000) result.failures.push(`cold ${coldMs}ms > 2000ms`);
      if (repInFlightMs > 500) result.failures.push(`repeat_inflight ${repInFlightMs}ms > 500ms`);
      if (result.stages.repeat_after_complete.p95Ms > 500) result.failures.push(`repeat_after_complete p95 ${result.stages.repeat_after_complete.p95Ms}ms > 500ms`);
      if (result.eventualCompletenessPct < 100) result.failures.push('missing valid NZBs on repeat');
      if (privateLeak) result.failures.push('private NZB leaked into shared SQLite');
    } else if (scenario === 'torbox_library_fallback') {
      adminSaveIndexers({ newznab: [{ name: 'FastNZB', url: 'https://fast-nzb.invalid/api', apiKey: 'syn-key' }] });
      // Part 1: Exact independent repro — 3 public English + 1 delayed 1400ms German library on SAME ID (langFirst=false & true)
      const idReproFalse = `tt840${runIdx}01`;
      const idReproTrue = `tt840${runIdx}02`;
      const makePub = (label, offset) => [1, 2, 3].map((j) => ({
        infoHash: makeHash(runIdx * 2000 + offset + j),
        title: `${label}.2024.1080p.English.WEB-DL.G${j}.mkv`,
        size: 1e9, seeders: 10, source: 'Torrentio',
      }));
      const pubFalse = makePub('LibReproFalse', 10);
      const pubTrue = makePub('LibReproTrue', 20);
      const libFalse = { hash: makeHash(runIdx * 2000 + 91), name: 'LibReproFalse.2024.2160p.German.TorBoxLib.mkv', download_type: 'torrent', size: 2e9 };
      const libTrue = { hash: makeHash(runIdx * 2000 + 92), name: 'LibReproTrue.2024.2160p.German.TorBoxLib.mkv', download_type: 'torrent', size: 2e9 };

      db.titles.put(`movie:${idReproFalse}`, { name: 'LibReproFalse', year: 2024 });
      db.torrents.saveForStremId(idReproFalse, pubFalse);
      db.scrapes.record(idReproFalse, pubFalse.length);

      db.titles.put(`movie:${idReproTrue}`, { name: 'LibReproTrue', year: 2024 });
      db.torrents.saveForStremId(idReproTrue, pubTrue);
      db.scrapes.record(idReproTrue, pubTrue.length);

      // Part 2: 20 fast-library IDs for statistically meaningful p95
      const fastIds = Array.from({ length: 20 }, (_, i) => `tt841${runIdx}${String(i).padStart(2, '0')}`);
      const fastPubMap = new Map();
      const fastLibMap = new Map();
      const byHash = new Map([
        ...pubFalse.map((r) => [r.infoHash, r]),
        ...pubTrue.map((r) => [r.infoHash, r]),
        [libFalse.hash, { infoHash: libFalse.hash, title: libFalse.name, size: libFalse.size }],
        [libTrue.hash, { infoHash: libTrue.hash, title: libTrue.name, size: libTrue.size }],
      ]);
      fastIds.forEach((sid, i) => {
        const rows = [1, 2, 3].map((j) => {
          const infoHash = makeHash(runIdx * 2000 + 100 + i * 10 + j);
          const row = { infoHash, title: `FastLib${i}.2024.1080p.English.WEB-DL.G${j}.mkv`, size: 1e9, seeders: 10, source: 'Torrentio' };
          byHash.set(infoHash, row);
          return row;
        });
        const lib = { hash: makeHash(runIdx * 2000 + 100 + i * 10 + 9), name: `FastLib${i}.2024.2160p.German.Lib.mkv`, download_type: 'torrent', size: 2e9 };
        byHash.set(lib.hash, { infoHash: lib.hash, title: lib.name, size: lib.size });
        fastPubMap.set(sid, rows);
        fastLibMap.set(sid, lib);
        db.titles.put(`movie:${sid}`, { name: `FastLib${i}`, year: 2024 });
        db.torrents.saveForStremId(sid, rows);
        db.scrapes.record(sid, rows.length);
      });

      let currentSlowLib = null;
      globalThis.fetch = async (input) => {
        const u = String(input);
        const parsed = new URL(u);
        if (parsed.hostname === 'api.torbox.app' && parsed.pathname === '/v1/api/downloads/search') {
          const q = parsed.searchParams.get('query') || '';
          if (q.includes('LibReproFalse')) { await wait(1400); return jsonResp({ success: true, data: [libFalse] }); }
          if (q.includes('LibReproTrue')) { await wait(1400); return jsonResp({ success: true, data: [libTrue] }); }
          const m = /FastLib(\d+)/.exec(q);
          if (m) {
            await wait(100);
            const sid = fastIds[Number(m[1])];
            return jsonResp({ success: true, data: [fastLibMap.get(sid)] });
          }
          return jsonResp({ success: true, data: currentSlowLib ? [currentSlowLib] : [] });
        }
        if (parsed.hostname === 'fast-nzb.invalid' && parsed.pathname === '/api') {
          await wait(20);
          return xmlResp(nzbXml([]));
        }
        if (parsed.hostname === 'api.torbox.app' && parsed.pathname === '/v1/api/torrents/checkcached') {
          const rows = parsed.searchParams.get('hash').split(',').map((h) => byHash.get(h)).filter(Boolean);
          await wait(30);
          return jsonResp({ data: rows.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
        }
        return handlePublicEmptyOrFail(u, unexpectedUrls);
      };

      const cfgFalse = normalizeConfig({ provider: 'torbox', providerKey: 'syn-lib-false', disableUncached: true, preferredLang: ['german'], langFirst: false });
      const cfgTrue = normalizeConfig({ provider: 'torbox', providerKey: 'syn-lib-true', disableUncached: true, preferredLang: ['german'], langFirst: true });

      // 4 consecutive requests for SAME idReproFalse (langFirst=false)
      const falseCounts = [];
      const falseHasDe = [];
      const falseMs = [];
      const expFalse = [...pubFalse.map((r) => r.infoHash), libFalse.hash].sort();
      let falseFinal = [];
      let falseFirstIds = [];
      for (let i = 0; i < 4; i++) {
        const t0 = performance.now();
        falseFinal = await getStreams({ type: 'movie', id: idReproFalse, cfg: cfgFalse, baseUrl });
        falseMs.push(Math.round(performance.now() - t0));
        const ids = stableIdsOf(falseFinal);
        if (i === 0) falseFirstIds = ids;
        falseCounts.push(ids.length);
        falseHasDe.push(ids.includes(libFalse.hash));
        if (i === 0) await wait(1600);
      }

      // 4 consecutive requests for SAME idReproTrue (langFirst=true)
      const trueCounts = [];
      const trueHasDe = [];
      const trueMs = [];
      const expTrue = [...pubTrue.map((r) => r.infoHash), libTrue.hash].sort();
      let trueFinal = [];
      for (let i = 0; i < 4; i++) {
        const t0 = performance.now();
        trueFinal = await getStreams({ type: 'movie', id: idReproTrue, cfg: cfgTrue, baseUrl });
        trueMs.push(Math.round(performance.now() - t0));
        const ids = stableIdsOf(trueFinal);
        trueCounts.push(ids.length);
        trueHasDe.push(ids.includes(libTrue.hash));
      }

      // 20 fast-library IDs (cold + warm repeat)
      const fastColdMs = [];
      const fastWarmMs = [];
      const fastInitPcts = [];
      const fastEvPcts = [];
      const fastWarmCounts = [];
      const langSet = new Set([...parseStreamLanguages(falseFinal), ...parseStreamLanguages(trueFinal)]);
      for (const sid of fastIds) {
        const exp = [...fastPubMap.get(sid).map((r) => r.infoHash), fastLibMap.get(sid).hash].sort();
        const t0 = performance.now();
        const c = await getStreams({ type: 'movie', id: sid, cfg: cfgFalse, baseUrl });
        fastColdMs.push(Math.round(performance.now() - t0));
        fastInitPcts.push(matchPct(stableIdsOf(c), exp));
        const t1 = performance.now();
        const w = await getStreams({ type: 'movie', id: sid, cfg: cfgFalse, baseUrl });
        fastWarmMs.push(Math.round(performance.now() - t1));
        const wIds = stableIdsOf(w);
        fastEvPcts.push(matchPct(wIds, exp));
        fastWarmCounts.push(wIds.length);
        for (const l of parseStreamLanguages(w)) langSet.add(l);
      }

      const leakedFalse = db.torrents.listForStremId(idReproFalse).some((r) => r.infoHash === libFalse.hash);
      const leakedTrue = db.torrents.listForStremId(idReproTrue).some((r) => r.infoHash === libTrue.hash);
      result.dbIntegrityOk = !leakedFalse && !leakedTrue;
      result.leaks = (leakedFalse ? 1 : 0) + (leakedTrue ? 1 : 0);

      result.stages.slow_lib_langFirst_false_req1 = summarize([falseMs[0]]);
      result.stages.slow_lib_langFirst_false_repeats = summarize(falseMs.slice(1));
      result.stages.slow_lib_langFirst_true_req1 = summarize([trueMs[0]]);
      result.stages.slow_lib_langFirst_true_repeats = summarize(trueMs.slice(1));
      result.stages.fast_lib_initial = summarize(fastColdMs);
      result.stages.fast_lib_warm = summarize(fastWarmMs);

      result.initialCompletenessPct = avg([matchPct(falseFirstIds, expFalse), ...fastInitPcts]);
      result.eventualCompletenessPct = avg([matchPct(stableIdsOf(falseFinal), expFalse), matchPct(stableIdsOf(trueFinal), expTrue), ...fastEvPcts]);
      result.uniqueValidAvg = avg([falseCounts[3], trueCounts[3], ...fastWarmCounts]);
      result.languages = [...langSet].sort();
      result.notes = {
        sameIdLangFirstFalse: { counts: falseCounts, germanPresent: falseHasDe, latenciesMs: falseMs },
        sameIdLangFirstTrue: { counts: trueCounts, germanPresent: trueHasDe, latenciesMs: trueMs },
        mode: tbMod.torboxSearchMode(),
      };
      if (trueMs[0] > 500) {
        result.upstreamBound.push(`slow_lib_langFirst_true_req1=${trueMs[0]}ms (upstream library delay 1400ms > 500ms; German preserved on req 1)`);
      }
      if (JSON.stringify(falseCounts) !== '[3,4,4,4]') result.failures.push(`langFirst=false expected [3,4,4,4], got ${JSON.stringify(falseCounts)}`);
      if (JSON.stringify(falseHasDe) !== '[false,true,true,true]') result.failures.push(`langFirst=false German expected [false,true,true,true], got ${JSON.stringify(falseHasDe)}`);
      if (JSON.stringify(trueCounts) !== '[4,4,4,4]') result.failures.push(`langFirst=true expected [4,4,4,4], got ${JSON.stringify(trueCounts)}`);
      if (falseMs[0] > 500) result.failures.push(`slow_lib_langFirst_false_req1 ${falseMs[0]}ms > 500ms`);
      if (falseMs.slice(1).some((m) => m > 500)) result.failures.push(`langFirst=false repeat > 500ms (${falseMs.slice(1)})`);
      if (trueMs.slice(1).some((m) => m > 500)) result.failures.push(`langFirst=true repeat > 500ms (${trueMs.slice(1)})`);
      if (result.stages.fast_lib_warm.p95Ms > 500) result.failures.push(`fast_lib_warm p95 ${result.stages.fast_lib_warm.p95Ms}ms > 500ms`);
      if (result.leaks > 0) result.failures.push('private library item leaked into shared SQLite');
    } else if (scenario === 'slow_upstream_sources') {
      adminSaveIndexers({ newznab: [{ name: 'FastNZB', url: 'https://slow-test-nzb.invalid/api', apiKey: 'syn-key' }] });
      const ids = Array.from({ length: 20 }, (_, i) => `tt850${runIdx}${String(i).padStart(2, '0')}`);
      const fixtures = new Map(ids.map((id, i) => [id, Array.from({ length: 6 }, (_, j) => ({
        infoHash: makeHash(runIdx * 3000 + i * 10 + j + 1),
        title: `SlowTest.2024.${j % 2 ? '1080p' : '2160p'}.German.WEB-DL.G${j}.mkv`,
        size: 1e9,
      }))]));
      const byHash = new Map([...fixtures.values()].flat().map((r) => [r.infoHash, r]));
      let tdbHits = 0;

      globalThis.fetch = async (input, init = {}) => {
        const u = String(input);
        const parsed = new URL(u);
        if (parsed.hostname === 'v3-cinemeta.strem.io') { await wait(50); return jsonResp({ meta: { name: 'SlowTest', year: 2024 } }); }
        if (parsed.hostname === 'torrentio.strem.fun') { await wait(200); return jsonResp({ streams: fixtures.get(parsed.pathname.match(/tt\d+/)[0]) || [] }); }
        if (parsed.hostname === 'zileanfortheweebs.midnightignite.me') { await wait(2600); return jsonResp([]); }
        if (parsed.hostname === 'solidtorrents.to') { await waitSignal(3200, init?.signal); return jsonResp({ results: [] }); }
        if (parsed.hostname === 'bitsearch.eu') { await waitSignal(3000, init?.signal); return new Response('', { status: 200, headers: { 'content-type': 'text/html' } }); }
        if (parsed.hostname === 'addon.peerflix.mov') { await waitSignal(2800, init?.signal); return jsonResp({ streams: [] }); }
        if (parsed.hostname === 'torrentsdb.com') { tdbHits++; return jsonResp({ error: 'rate limited' }, 429, { 'retry-after': '120' }); }
        if (parsed.hostname === 'api.torbox.app' && parsed.pathname === '/v1/api/downloads/search') { await wait(120); return jsonResp({ success: true, data: [] }); }
        if (parsed.hostname === 'slow-test-nzb.invalid' && parsed.pathname === '/api') { await wait(20); return xmlResp(nzbXml([])); }
        if (parsed.hostname === 'api.torbox.app' && parsed.pathname === '/v1/api/torrents/checkcached') {
          const rows = parsed.searchParams.get('hash').split(',').map((h) => byHash.get(h)).filter(Boolean);
          await wait(90);
          return jsonResp({ data: rows.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
        }
        return handlePublicEmptyOrFail(u, unexpectedUrls);
      };

      const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'syn-slow-key', disableUncached: true, preferredLang: ['german'] });
      const coldMs = [];
      const warmMs = [];
      const initPcts = [];
      const evPcts = [];
      const uniqueCounts = [];
      const langSet = new Set();
      for (let i = 0; i < ids.length; i += 5) {
        const wave = ids.slice(i, i + 5);
        await Promise.all(wave.map(async (id) => {
          const t0 = performance.now();
          const c = await getStreams({ type: 'movie', id, cfg, baseUrl });
          coldMs.push(Math.round(performance.now() - t0));
          initPcts.push(matchPct(stableIdsOf(c), fixtures.get(id).map((r) => r.infoHash)));
          for (const l of parseStreamLanguages(c)) langSet.add(l);
        }));
      }
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline && !ids.every((id) => db.scrapes.get(id)?.found === 6)) await wait(50);
      if (!ids.every((id) => db.scrapes.get(id)?.found === 6)) {
        result.dbIntegrityOk = false;
        result.failures.push('slow_upstream_sources cold DB snapshot incomplete');
      }
      for (let i = 0; i < ids.length; i += 5) {
        const wave = ids.slice(i, i + 5);
        await Promise.all(wave.map(async (id) => {
          const t1 = performance.now();
          const w = await getStreams({ type: 'movie', id, cfg, baseUrl });
          warmMs.push(Math.round(performance.now() - t1));
          const got = stableIdsOf(w);
          evPcts.push(matchPct(got, fixtures.get(id).map((r) => r.infoHash)));
          uniqueCounts.push(got.length);
        }));
      }
      result.stages.cold = summarize(coldMs);
      result.stages.warm = summarize(warmMs);
      result.initialCompletenessPct = avg(initPcts);
      result.eventualCompletenessPct = avg(evPcts);
      result.uniqueValidAvg = avg(uniqueCounts);
      result.languages = [...langSet].sort();
      result.notes = { torrentsdbRequestsAfter429: tdbHits };
      if (tdbHits > 1) result.failures.push(`TorrentsDB not backed off on 429 (hits=${tdbHits})`);
      if (result.stages.cold.p95Ms > 2000) result.failures.push(`cold p95 ${result.stages.cold.p95Ms} > 2000`);
      if (result.stages.warm.p95Ms > 500) result.failures.push(`warm p95 ${result.stages.warm.p95Ms} > 500`);
      if (result.eventualCompletenessPct < 100) result.failures.push('missing expected items on warm');
    } else if (scenario === 'cache_modes_cold_warm_stale') {
      adminSaveIndexers({ newznab: [{ name: 'CacheNZB', url: 'https://cache-nzb.invalid/api', apiKey: 'syn-key' }] });
      const ids = Array.from({ length: 20 }, (_, i) => `tt860${runIdx}${String(i).padStart(2, '0')}`);
      const staleIds = Array.from({ length: 20 }, (_, i) => `tt869${runIdx}${String(i).padStart(2, '0')}`);
      const baseRows = new Map();
      const lateRows = new Map();
      const byHash = new Map();
      for (const [arr, offset] of [[ids, 0], [staleIds, 400]]) {
        for (let i = 0; i < arr.length; i++) {
          const sid = arr[i];
          const rows = [1, 2, 3].map((j) => ({
            infoHash: makeHash(runIdx * 5000 + offset + i * 10 + j),
            title: `CacheTest.2024.${j === 1 ? '2160p' : '1080p'}.German.WEB-DL.G${j}.mkv`,
            size: 1e9, seeders: 10, source: 'Torrentio',
          }));
          const late = { infoHash: makeHash(runIdx * 5000 + offset + i * 10 + 9), title: 'CacheTest.2024.2160p.English.Late.G9.mkv', size: 2e9, seeders: 50, source: 'Zilean' };
          baseRows.set(sid, rows);
          lateRows.set(sid, late);
          for (const r of rows) byHash.set(r.infoHash, r);
          byHash.set(late.infoHash, late);
          if (offset === 400) {
            db.titles.put(`movie:${sid}`, { name: 'CacheTest', year: 2024 });
            db.torrents.saveForStremId(sid, rows);
            db.scrapes.record(sid, 3, Date.now() - 2 * 3600_000);
          }
        }
      }
      let phase = 'cold';

      globalThis.fetch = async (input) => {
        const u = String(input);
        const parsed = new URL(u);
        if (parsed.hostname === 'v3-cinemeta.strem.io') { await wait(50); return jsonResp({ meta: { name: 'CacheTest', year: 2024 } }); }
        if (parsed.hostname === 'torrentio.strem.fun') { await wait(200); return jsonResp({ streams: baseRows.get(parsed.pathname.match(/tt\d+/)[0]) || [] }); }
        if (parsed.hostname === 'zileanfortheweebs.midnightignite.me') {
          const sid = parsed.searchParams.get('imdb_id') || u.match(/tt\d+/)?.[0];
          await wait(phase === 'cold' ? 1600 : 2200);
          const late = lateRows.get(sid);
          return jsonResp(phase === 'stale' && late ? [{ info_hash: late.infoHash, raw_title: late.title, size: late.size }] : []);
        }
        if (parsed.hostname === 'cache-nzb.invalid' && parsed.pathname === '/api') { await wait(15); return xmlResp(nzbXml([])); }
        if (parsed.hostname === 'api.torbox.app' && parsed.pathname === '/v1/api/downloads/search') { await wait(100); return jsonResp({ success: true, data: [] }); }
        if (parsed.hostname === 'api.torbox.app' && parsed.pathname === '/v1/api/torrents/checkcached') {
          const rows = parsed.searchParams.get('hash').split(',').map((h) => byHash.get(h)).filter(Boolean);
          await wait(80);
          return jsonResp({ data: rows.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
        }
        return handlePublicEmptyOrFail(u, unexpectedUrls);
      };

      const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'syn-modes-key', disableUncached: true, preferredLang: ['german'] });
      const coldMs = [], warmMs = [], staleMs = [];
      const staleInitPcts = [];
      const staleAfterPcts = [];
      const uniqueCounts = [];
      const langSet = new Set();

      phase = 'cold';
      for (let i = 0; i < ids.length; i += 5) {
        await Promise.all(ids.slice(i, i + 5).map(async (sid) => {
          const t0 = performance.now();
          await getStreams({ type: 'movie', id: sid, cfg, baseUrl });
          coldMs.push(Math.round(performance.now() - t0));
        }));
      }
      const coldDeadline = Date.now() + 15_000;
      while (Date.now() < coldDeadline && !ids.every((sid) => db.scrapes.get(sid)?.found === 3 && db.torrents.listForStremId(sid).length === 3)) {
        await wait(50);
      }
      for (const sid of ids) if (db.torrents.listForStremId(sid).length !== 3) result.dbIntegrityOk = false;

      phase = 'warm';
      for (let i = 0; i < ids.length; i += 5) {
        await Promise.all(ids.slice(i, i + 5).map(async (sid) => {
          const t0 = performance.now();
          await getStreams({ type: 'movie', id: sid, cfg, baseUrl });
          warmMs.push(Math.round(performance.now() - t0));
        }));
      }

      phase = 'stale';
      for (let i = 0; i < staleIds.length; i += 5) {
        await Promise.all(staleIds.slice(i, i + 5).map(async (sid) => {
          const exp4 = [...baseRows.get(sid).map((r) => r.infoHash), lateRows.get(sid).infoHash].sort();
          const t0 = performance.now();
          const s = await getStreams({ type: 'movie', id: sid, cfg, baseUrl });
          staleMs.push(Math.round(performance.now() - t0));
          staleInitPcts.push(matchPct(stableIdsOf(s), exp4));
        }));
      }
      const staleDeadline = Date.now() + 15_000;
      while (Date.now() < staleDeadline && !staleIds.every((sid) => db.torrents.listForStremId(sid).length === 4)) await wait(100);
      let fullAfterStale = 0;
      for (const sid of staleIds) {
        const exp4 = [...baseRows.get(sid).map((r) => r.infoHash), lateRows.get(sid).infoHash].sort();
        const dbIds = db.torrents.listForStremId(sid).map((r) => r.infoHash).sort();
        if (matchPct(dbIds, exp4) === 100) fullAfterStale++;
        const after = await getStreams({ type: 'movie', id: sid, cfg, baseUrl });
        const got = stableIdsOf(after);
        staleAfterPcts.push(matchPct(got, exp4));
        uniqueCounts.push(got.length);
        for (const l of parseStreamLanguages(after)) langSet.add(l);
      }

      result.dbIntegrityOk = result.dbIntegrityOk && fullAfterStale === staleIds.length;
      result.stages.cold = summarize(coldMs);
      result.stages.warm = summarize(warmMs);
      result.stages.stale = summarize(staleMs);
      result.initialCompletenessPct = avg(staleInitPcts);
      result.eventualCompletenessPct = avg(staleAfterPcts);
      result.uniqueValidAvg = avg(uniqueCounts);
      result.languages = [...langSet].sort();
      result.notes = { fullAfterStale, totalIds: staleIds.length };
      if (result.stages.cold.p95Ms > 2000) result.failures.push(`cold p95 ${result.stages.cold.p95Ms} > 2000`);
      if (result.stages.warm.p95Ms > 500) result.failures.push(`warm p95 ${result.stages.warm.p95Ms} > 500`);
      if (!result.dbIntegrityOk) result.failures.push(`stale background persistence incomplete (${fullAfterStale}/${staleIds.length})`);
    } else if (scenario === 'concurrent_requests') {
      adminSaveIndexers({ newznab: [{ name: 'ConcNZB', url: 'https://conc-nzb.invalid/api', apiKey: 'syn-key' }] });
      const sameId = `tt870${runIdx}00`;
      const distinctIds = Array.from({ length: 15 }, (_, i) => `tt870${runIdx}${String(i + 1).padStart(2, '0')}`);
      const allIds = [sameId, ...distinctIds];
      const fixtures = new Map(allIds.map((id, i) => [id, [1, 2, 3].map((j) => ({
        infoHash: makeHash(runIdx * 7000 + i * 10 + j),
        title: `Conc.2024.${j === 1 ? '2160p' : '1080p'}.German.WEB-DL.G${j}.mkv`, size: 1e9,
      }))]));
      const byHash = new Map([...fixtures.values()].flat().map((r) => [r.infoHash, r]));
      const torrentioCounts = new Map();
      const nzbCounts = new Map();

      globalThis.fetch = async (input) => {
        const u = String(input);
        const parsed = new URL(u);
        if (parsed.hostname === 'v3-cinemeta.strem.io') { await wait(50); return jsonResp({ meta: { name: 'Conc', year: 2024 } }); }
        if (parsed.hostname === 'torrentio.strem.fun') {
          const id = parsed.pathname.match(/tt\d+/)[0];
          torrentioCounts.set(id, (torrentioCounts.get(id) || 0) + 1);
          await wait(220);
          return jsonResp({ streams: fixtures.get(id) || [] });
        }
        if (parsed.hostname === 'conc-nzb.invalid' && parsed.pathname === '/api') {
          const id = `tt${parsed.searchParams.get('imdbid')}`;
          nzbCounts.set(id, (nzbCounts.get(id) || 0) + 1);
          await wait(80);
          return xmlResp(nzbXml([]));
        }
        if (parsed.hostname === 'zileanfortheweebs.midnightignite.me') { await wait(1600); return jsonResp([]); }
        if (parsed.hostname === 'api.torbox.app' && parsed.pathname === '/v1/api/downloads/search') { await wait(100); return jsonResp({ success: true, data: [] }); }
        if (parsed.hostname === 'api.torbox.app' && parsed.pathname === '/v1/api/torrents/checkcached') {
          const rows = parsed.searchParams.get('hash').split(',').map((h) => byHash.get(h)).filter(Boolean);
          await wait(90);
          return jsonResp({ data: rows.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
        }
        return handlePublicEmptyOrFail(u, unexpectedUrls);
      };

      const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'syn-conc-key', disableUncached: true, preferredLang: ['german'] });
      const batch = [sameId, sameId, sameId, sameId, sameId, ...distinctIds];
      const out = await Promise.all(batch.map(async (id) => {
        const t0 = performance.now();
        const list = await getStreams({ type: 'movie', id, cfg, baseUrl });
        return { id, ms: Math.round(performance.now() - t0), ids: stableIdsOf(list), langs: parseStreamLanguages(list) };
      }));
      await wait(1800);
      const ms = out.map((x) => x.ms);
      const pcts = out.map((x) => matchPct(x.ids, fixtures.get(x.id).map((r) => r.infoHash)));
      result.stages.concurrent_cold = summarize(ms);
      result.initialCompletenessPct = avg(pcts);
      result.eventualCompletenessPct = result.initialCompletenessPct;
      result.uniqueValidAvg = avg(out.map((x) => x.ids.length));
      result.languages = [...new Set(out.flatMap((x) => x.langs))].sort();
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
      const privB = { hash: makeHash(runIdx * 900 + 20), raw_title: 'Shared.2024.2160p.Hindi.PrivB.mkv', name: 'Shared.2024.2160p.Hindi.PrivB.mkv', download_type: 'torrent', size: 2e9, cached: true };
      const nzbA = { url: `https://acct-a.invalid/dl/${id}?apikey=key-a`, title: 'Shared.2024.2160p.German.NzbA.mkv', size: 2e9 };
      const nzbB = { url: `https://acct-b.invalid/dl/${id}?apikey=key-b`, title: 'Shared.2024.2160p.Urdu.NzbB.mkv', size: 2e9 };
      nzbA.hash = md5(nzbA.url); nzbB.hash = md5(nzbB.url);
      const files = new Map([[pubRow.infoHash, pubRow.title], [privA.hash, privA.raw_title], [privB.hash, privB.raw_title]]);

      globalThis.fetch = async (input, init = {}) => {
        const u = String(input);
        const parsed = new URL(u);
        const isA = String(init.headers?.authorization || '').includes('tb-acct-a');
        if (parsed.hostname === 'v3-cinemeta.strem.io') return jsonResp({ meta: { name: 'Shared', year: 2024 } });
        if (parsed.hostname === 'torrentio.strem.fun') { await wait(120); return jsonResp({ streams: [pubRow] }); }
        if (parsed.hostname === 'zileanfortheweebs.midnightignite.me') return jsonResp([]);
        if (parsed.hostname === 'api.torbox.app' && parsed.pathname === '/v1/api/downloads/search') { await wait(120); return jsonResp({ success: true, data: [isA ? privA : privB] }); }
        if (parsed.hostname === 'acct-a.invalid' && parsed.pathname === '/api') return u.includes('key-a') ? xmlResp(nzbXml([nzbA])) : xmlResp('', 403);
        if (parsed.hostname === 'acct-b.invalid' && parsed.pathname === '/api') return u.includes('key-b') ? xmlResp(nzbXml([nzbB])) : xmlResp('', 403);
        if (parsed.hostname === 'api.torbox.app' && parsed.pathname === '/v1/api/usenet/checkcached') return filterUsenetCheck(init, [isA ? nzbA : nzbB]);
        if (parsed.hostname === 'api.torbox.app' && parsed.pathname === '/v1/api/torrents/checkcached') {
          const hashes = parsed.searchParams.get('hash').split(',');
          const allowed = isA ? new Set([pubRow.infoHash, privA.hash]) : new Set([pubRow.infoHash, privB.hash]);
          return jsonResp({ data: hashes.filter((h) => allowed.has(h)).map((h) => ({ hash: h, files: [{ id: 1, name: files.get(h), size: 1e9 }] })) });
        }
        return handlePublicEmptyOrFail(u, unexpectedUrls);
      };

      const cfgA = normalizeConfig({ provider: 'torbox', providerKey: 'tb-acct-a', disableUncached: true, preferredLang: ['german'], userNewznab: [{ name: 'IdxA', url: 'https://acct-a.invalid/api', apiKey: 'key-a' }] });
      const cfgB = normalizeConfig({ provider: 'torbox', providerKey: 'tb-acct-b', disableUncached: true, preferredLang: ['urdu'], userNewznab: [{ name: 'IdxB', url: 'https://acct-b.invalid/api', apiKey: 'key-b' }] });

      const t0 = performance.now();
      const [resA, resB] = await Promise.all([
        getStreams({ type: 'movie', id, cfg: cfgA, baseUrl }),
        getStreams({ type: 'movie', id, cfg: cfgB, baseUrl }),
      ]);
      const elapsed = Math.round(performance.now() - t0);
      const idsA = stableIdsOf(resA);
      const idsB = stableIdsOf(resB);
      const expA = [pubRow.infoHash, privA.hash, nzbA.hash].sort();
      const expB = [pubRow.infoHash, privB.hash, nzbB.hash].sort();
      let leaks = 0;
      if (idsA.includes(privB.hash) || idsA.includes(nzbB.hash)) leaks++;
      if (idsB.includes(privA.hash) || idsB.includes(nzbA.hash)) leaks++;
      const dbHashes = new Set(db.torrents.listForStremId(id).map((r) => r.infoHash));
      if (dbHashes.has(privA.hash) || dbHashes.has(privB.hash)) leaks++;

      result.stages.concurrent_accounts = summarize([elapsed]);
      result.leaks = leaks;
      result.uniqueValidAvg = (idsA.length + idsB.length) / 2;
      result.initialCompletenessPct = avg([matchPct(idsA, expA), matchPct(idsB, expB)]);
      result.eventualCompletenessPct = result.initialCompletenessPct;
      result.languages = [...new Set([...parseStreamLanguages(resA), ...parseStreamLanguages(resB)])].sort();
      result.dbIntegrityOk = !dbHashes.has(privA.hash) && !dbHashes.has(privB.hash);
      result.notes = { expectedA: expA, actualA: idsA, expectedB: expB, actualB: idsB };
      if (leaks > 0) result.failures.push(`cross-account leaks detected: ${leaks}`);
      if (result.eventualCompletenessPct < 100) result.failures.push(`account identities mismatch`);
      _setLookup();
    }

    result.unexpectedRequests = unexpectedUrls.length;
    if (unexpectedUrls.length > 0) {
      result.failures.push(`unexpected mock URLs (${unexpectedUrls.length}): ${unexpectedUrls.slice(0, 5).join(', ')}`);
    }
  } finally {
    // Keep mock fetch active on exit paths so background scrapes never hit the live network.
    adminSaveIndexers({ newznab: [], torznab: [] });
  }

  console.log(JSON.stringify(result));
  process.exit(0);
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
        timeout: 120_000,
      }).trim().split('\n').at(-1);
      runs.push(JSON.parse(stdout));
    }
    const stageNames = [...new Set(runs.flatMap((x) => Object.keys(x.stages)))];
    const aggStages = {};
    for (const st of stageNames) {
      const p95s = runs.map((x) => x.stages[st]?.p95Ms).filter((v) => v != null);
      const medians = runs.map((x) => x.stages[st]?.medianMs).filter((v) => v != null);
      const maxes = runs.map((x) => x.stages[st]?.maxMs).filter((v) => v != null);
      const sampleSizePerRun = runs[0]?.stages[st]?.count || 0;
      aggStages[st] = {
        sampleSizePerRun,
        statisticallyMeaningfulP95: runs.every((x) => x.stages[st]?.statisticallyMeaningfulP95),
        p95PerRun: p95s,
        avgP95: avg(p95s),
        worstP95: Math.max(...p95s),
        avgMedian: avg(medians),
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
      unexpectedRequests: runs.reduce((a, b) => a + b.unexpectedRequests, 0),
      stages: aggStages,
      initialCompletenessPctAvg: avg(runs.map((x) => x.initialCompletenessPct)),
      eventualCompletenessPctAvg: avg(runs.map((x) => x.eventualCompletenessPct)),
      uniqueValidAvg: avg(runs.map((x) => x.uniqueValidAvg)),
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
