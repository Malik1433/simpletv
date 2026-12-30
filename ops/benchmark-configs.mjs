// Expanded 12-configuration synthetic benchmark suite for SimpleTV.
// Strictly mocks EVERY active public source host, TorBox library mode, Newznab,
// extra Stremio addons, Premiumize, and StremThru. Any unexpected URL FAILS the run.
// Uses 100% INDEPENDENT, MANUALLY DEFINED ordered stable-ID expectations
// (ZERO imports from server/pipeline/*). Validates:
//   - exact expected identities
//   - unexpected extra results
//   - missing results
//   - duplicate results
//   - exact first-position ranking & full ordering
//   - cold (initial), warm (first & repeat), eventual, and stale completeness separately
//
// Usage:
//   node ops/benchmark-configs.mjs
//   node ops/benchmark-configs.mjs --configs default_torbox,torbox_custom_sort --report-only
//   node ops/benchmark-configs.mjs --worker <configName> <runIdx>

import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

const SELF = fileURLToPath(import.meta.url);
const RUNS = 3;
const SAMPLE_SIZE = 20;
const CONCURRENCY = 3;

const ALL_CONFIGS = [
  'default_torbox',
  'torbox_newznab',
  'torbox_extra_addon',
  'torbox_delayed_addon',
  'torbox_custom_sort',
  'torbox_extra_provider',
  'torbox_all_combined',
  'preset_german_first',
  'preset_hindi_first',
  'preset_urdu_first',
  'preset_best_quality',
  'preset_instant_only',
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

// Raw (non-deduplicated) ordered stable IDs extracted from stream URLs.
function rawStableIdsOf(streams) {
  return streams.map((s) => {
    const m = /\/(?:playback|resolve)\/[^/]+\/([a-f0-9]{32,40})(?:\/|\?|$)/i.exec(s.url || '');
    return m ? m[1].toLowerCase() : `NO_ID:${s.name}`;
  });
}

function validateOrdered(streams, expectedOrderedIds) {
  const actual = rawStableIdsOf(streams);
  const seen = new Set();
  const duplicates = [];
  for (const id of actual) {
    if (seen.has(id)) duplicates.push(id);
    seen.add(id);
  }
  const expectedSet = new Set(expectedOrderedIds);
  const missing = expectedOrderedIds.filter((id) => !seen.has(id));
  const extra = [...seen].filter((id) => !expectedSet.has(id));
  const firstMatches = actual[0] === expectedOrderedIds[0];
  const orderMatches = actual.length === expectedOrderedIds.length && actual.every((id, i) => id === expectedOrderedIds[i]);
  const completenessPct = expectedOrderedIds.length
    ? Math.round(((expectedOrderedIds.length - missing.length) / expectedOrderedIds.length) * 1000) / 10
    : 100;
  const ok = !missing.length && !extra.length && !duplicates.length && firstMatches && orderMatches;
  return { ok, completenessPct, missing, extra, duplicates, firstMatches, orderMatches, actual, expected: expectedOrderedIds };
}

function jsonResp(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function xmlResp(xml, status = 200) {
  return new Response(xml, { status, headers: { 'content-type': 'application/xml' } });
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
      <newznab:attr name="grabs" value="${it.grabs || 4}" />
    </item>`).join('');
  return `<?xml version="1.0"?><rss version="2.0" xmlns:newznab="http://www.newznab.com/DTD/2010/feeds/attributes/"><channel>${body}</channel></rss>`;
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

// Independent manually defined ordered key expectations (NO production pipeline calls!).
// Fixture keys: G0 (4K BluRay pref 8GB 150s), G1 (4K WEB-DL pref 6GB 70s), G2 (4K WEB-DL French 5GB 35s),
//               G3 (1080p WEB-DL pref 4GB 18s), G4 (1080p WEB-DL pref 3.5GB 9s), G5 (1080p WEB-DL French 2GB 2s),
//               NZB (4K WEB-DL pref 3GB 4 grabs), ADDON (4K BluRay REMUX DV Atmos pref 20GB 300s).
function specFor(name, presetById) {
  const base = {
    useNzb: false,
    useAddon: false,
    addonDelayMs: 0,
    addonNonEmpty: false,
    useExtraProvider: false,
    useCustomSort: false,
    presetId: null,
    preferredLang: ['german'],
    langToken: 'German',
    includeUncachedFixture: false,
    expectedOrderKeys: ['G0', 'G1', 'G2', 'G3', 'G4', 'G5'],
  };
  switch (name) {
    case 'default_torbox':
      return { ...base, expectedOrderKeys: ['G0', 'G1', 'G2', 'G3', 'G4', 'G5'] };
    case 'torbox_newznab':
      return { ...base, useNzb: true, expectedOrderKeys: ['G0', 'G1', 'NZB', 'G2', 'G3', 'G4', 'G5'] };
    case 'torbox_extra_addon':
      return { ...base, useNzb: true, useAddon: true, addonDelayMs: 0, addonNonEmpty: false, expectedOrderKeys: ['G0', 'G1', 'NZB', 'G2', 'G3', 'G4', 'G5'] };
    case 'torbox_delayed_addon':
      return { ...base, useNzb: true, useAddon: true, addonDelayMs: 700, addonNonEmpty: true, expectedOrderKeys: ['ADDON', 'G0', 'G1', 'NZB', 'G2', 'G3', 'G4', 'G5'] };
    case 'torbox_custom_sort':
      return { ...base, useNzb: true, useCustomSort: true, expectedOrderKeys: ['G0', 'G1', 'G2', 'NZB', 'G3', 'G4', 'G5'] };
    case 'torbox_extra_provider':
      return { ...base, useNzb: true, useExtraProvider: true, expectedOrderKeys: ['G0', 'G1', 'NZB', 'G2', 'G3', 'G4', 'G5'] };
    case 'torbox_all_combined':
      return { ...base, useNzb: true, useAddon: true, addonDelayMs: 0, addonNonEmpty: true, useExtraProvider: true, useCustomSort: true, expectedOrderKeys: ['ADDON', 'G0', 'G1', 'G2', 'NZB', 'G3', 'G4', 'G5'] };
    case 'preset_german_first':
      return { ...base, useNzb: true, presetId: 'german', preferredLang: presetById('german').settings.preferredLang, langToken: 'German', expectedOrderKeys: ['G0', 'G1', 'NZB', 'G3', 'G4', 'G5'] };
    case 'preset_hindi_first':
      return { ...base, useNzb: true, presetId: 'hindi', preferredLang: presetById('hindi').settings.preferredLang, langToken: 'Hindi', expectedOrderKeys: ['G0', 'G1', 'NZB', 'G3', 'G4', 'G5'] };
    case 'preset_urdu_first':
      return { ...base, useNzb: true, presetId: 'urdu', preferredLang: presetById('urdu').settings.preferredLang, langToken: 'Urdu', expectedOrderKeys: ['G0', 'G1', 'NZB', 'G3', 'G4', 'G5'] };
    case 'preset_best_quality':
      return { ...base, useNzb: true, presetId: 'best', preferredLang: [], langToken: 'German', expectedOrderKeys: ['G0', 'G1', 'G2', 'NZB', 'G3', 'G4', 'G5'] };
    case 'preset_instant_only':
      return { ...base, useNzb: true, presetId: 'instant', preferredLang: presetById('instant').settings.preferredLang, langToken: 'Hindi', includeUncachedFixture: true, expectedOrderKeys: ['G0', 'G1', 'NZB', 'G3', 'G4', 'G5'] };
    default:
      throw new Error(`Unknown config: ${name}`);
  }
}

async function runWorker(configName, runIdx) {
  process.env.DB_PATH = ':memory:';
  process.env.NODE_ENV = 'test';
  delete process.env.TORBOX_SEARCH_MODE;
  delete process.env.TORBOX_SEARCH_API_BASE;

  console.warn = () => {};
  console.error = () => {};

  const { normalizeConfig } = await import('../server/config.js');
  const { getDb } = await import('../server/db.js');
  const { getStreams } = await import('../server/addon.js');
  const { adminSaveIndexers } = await import('../server/billing.js');
  const { _setLookup } = await import('../server/ssrf.js');
  const { resetHostGuards } = await import('../server/sources/util.js');
  const tbMod = await import('../server/sources/torbox-search.js');
  const idxMod = await import('../server/sources/index.js');
  const nzbMod = await import('../server/sources/newznab.js');
  const { presetById } = await import('../web/src/presets.js');

  const spec = specFor(configName, presetById);
  const db = getDb();
  const baseUrl = 'https://bench.invalid';
  const unexpectedUrls = [];
  const cfgIdx = ALL_CONFIGS.indexOf(configName) + 1;

  try {
    resetHostGuards();
    tbMod.resetTorboxSearchState?.();
    nzbMod.clearNewznabCache?.();
    idxMod.clearPrivateUsenetCache?.();
    idxMod.clearPrivateLibraryCache?.();
    idxMod.clearPrivateAddonCache?.();
    _setLookup(async () => [{ address: '93.184.216.34' }]);
    adminSaveIndexers(spec.useNzb
      ? { newznab: [{ name: 'CfgBenchNZB', url: 'https://nzb-cfg.invalid/api', apiKey: 'syn-key' }] }
      : { newznab: [], torznab: [] });

    const coldIds = Array.from({ length: SAMPLE_SIZE }, (_, i) => `tt6${String(cfgIdx).padStart(2, '0')}${runIdx}${String(i).padStart(2, '0')}`);
    const staleIds = Array.from({ length: SAMPLE_SIZE }, (_, i) => `tt7${String(cfgIdx).padStart(2, '0')}${runIdx}${String(i).padStart(2, '0')}`);
    const allIds = [...coldIds, ...staleIds];
    const fixtures = new Map();
    const byHash = new Map();
    const nzbById = new Map();
    const addonById = new Map();
    const keyMapById = new Map();
    const pmOnlyHashes = new Set();
    const uncachedHashes = new Set();

    allIds.forEach((id, i) => {
      const baseNum = cfgIdx * 100000 + runIdx * 10000 + i * 10;
      const g = (j, res, qual, lang, size, seeders, label) => ({
        infoHash: makeHash(baseNum + j + 1),
        title: `CfgBench${cfgIdx}.${id.slice(-2)}.2024.${res}.${qual}.${lang}.${label}.mkv`,
        size,
        seeders,
        source: 'Torrentio',
      });
      const rows = [
        g(0, '2160p', 'BluRay', spec.langToken, 8_000_000_000, 150, 'G0'),
        g(1, '2160p', 'WEB-DL', spec.langToken, 6_000_000_000, 70, 'G1'),
        g(2, '2160p', 'WEB-DL', 'French', 5_000_000_000, 35, 'G2'),
        g(3, '1080p', 'WEB-DL', spec.langToken, 4_000_000_000, 18, 'G3'),
        g(4, '1080p', 'WEB-DL', spec.langToken, 3_500_000_000, 9, 'G4'),
        g(5, '1080p', 'WEB-DL', 'French', 2_000_000_000, 2, 'G5'),
      ];
      if (spec.includeUncachedFixture) {
        const unc = g(6, '1080p', 'WEB-DL', spec.langToken, 1_000_000_000, 1, 'G6UNC');
        rows.push(unc);
        uncachedHashes.add(unc.infoHash);
      }
      for (const r of rows) byHash.set(r.infoHash, r);
      if (spec.useExtraProvider) pmOnlyHashes.add(rows[5].infoHash);
      fixtures.set(id, rows);

      const nUrl = `https://nzb-cfg.invalid/get?id=${id}&apikey=syn-key`;
      const nzb = {
        url: nUrl,
        hash: md5(nUrl),
        title: `CfgBench${cfgIdx}.${id.slice(-2)}.2024.2160p.WEB-DL.${spec.langToken}.NZB.mkv`,
        size: 3_000_000_000,
        grabs: 4,
      };
      nzbById.set(id, nzb);

      const aRow = {
        infoHash: makeHash(cfgIdx * 100000 + runIdx * 10000 + 8000 + i),
        title: `CfgBench${cfgIdx}.${id.slice(-2)}.2024.2160p.BluRay.REMUX.DV.Atmos.${spec.langToken}.Addon.mkv`,
        size: 20_000_000_000,
        seeders: 300,
      };
      addonById.set(id, aRow);
      if (spec.addonNonEmpty) byHash.set(aRow.infoHash, aRow);

      keyMapById.set(id, {
        G0: rows[0].infoHash,
        G1: rows[1].infoHash,
        G2: rows[2].infoHash,
        G3: rows[3].infoHash,
        G4: rows[4].infoHash,
        G5: rows[5].infoHash,
        NZB: nzb.hash,
        ADDON: aRow.infoHash,
      });

      if (id.startsWith('tt7')) {
        db.titles.put(`movie:${id}`, { name: `CfgBench${cfgIdx} ${id.slice(-2)}`, year: 2024 });
        db.torrents.saveForStremId(id, rows);
        db.scrapes.record(id, rows.length, Date.now() - 2 * 3600_000);
      }
    });
    const allNzbs = [...nzbById.values()];
    const expectedPubCount = spec.includeUncachedFixture ? 7 : 6;

    // Cross-account isolation probe ID (separate from latency stages).
    const isoId = `tt9${String(cfgIdx).padStart(2, '0')}${runIdx}99`;
    const isoPub = { infoHash: makeHash(cfgIdx * 100000 + runIdx * 10000 + 9901), title: `IsoCfg${cfgIdx}.2024.1080p.English.Pub.mkv`, size: 1e9, seeders: 10, source: 'Torrentio' };
    const isoPrivA = { infoHash: makeHash(cfgIdx * 100000 + runIdx * 10000 + 9902), title: `IsoCfg${cfgIdx}.2024.2160p.${spec.langToken}.AcctA.mkv`, size: 5e9 };
    const isoPrivB = { infoHash: makeHash(cfgIdx * 100000 + runIdx * 10000 + 9903), title: `IsoCfg${cfgIdx}.2024.2160p.${spec.langToken}.AcctB.mkv`, size: 5e9 };
    byHash.set(isoPub.infoHash, isoPub);
    byHash.set(isoPrivA.infoHash, isoPrivA);
    byHash.set(isoPrivB.infoHash, isoPrivB);
    db.titles.put(`movie:${isoId}`, { name: `IsoCfg${cfgIdx}`, year: 2024 });
    db.torrents.saveForStremId(isoId, [isoPub]);
    db.scrapes.record(isoId, 1);

    const tbDelay = (u) => {
      const q = new URL(u).searchParams.get('query') || '';
      const num = Number((q.match(/(\d+)$/) || [0, 0])[1]);
      return num % 2 ? 150 : 2400;
    };

    globalThis.fetch = async (input, init = {}) => {
      const u = String(input);
      const p = new URL(u);
      const h = p.hostname;
      const path = p.pathname;

      if (h === 'v3-cinemeta.strem.io') {
        const id = path.match(/tt\d+/)?.[0] || 'tt0000000';
        await wait(40);
        return jsonResp({ meta: { name: `CfgBench${cfgIdx} ${id.slice(-2)}`, year: 2024 } });
      }
      if (h === 'torrentio.strem.fun') {
        const id = path.match(/tt\d+/)?.[0];
        await wait(200);
        const rows = (fixtures.get(id) || []).map((r) => ({
          infoHash: r.infoHash,
          title: `${r.title}\n👤 ${r.seeders} 💾 ${(r.size / 1e9).toFixed(1)} GB`,
        }));
        return jsonResp({ streams: rows });
      }
      if (h === 'zileanfortheweebs.midnightignite.me') {
        await wait(2600);
        return jsonResp([]);
      }
      if (h === 'api.torbox.app' && path === '/v1/api/downloads/search') {
        await wait(tbDelay(u));
        return jsonResp({ success: true, data: [] });
      }
      if (h === 'api.torbox.app' && path === '/v1/api/torrents/checkcached') {
        const isA = String(init.headers?.authorization || '').includes('iso-a');
        const isB = String(init.headers?.authorization || '').includes('iso-b');
        const hashes = (p.searchParams.get('hash') || '').split(',');
        await wait(40);
        const rows = hashes.filter((xh) => {
          if (pmOnlyHashes.has(xh) || uncachedHashes.has(xh)) return false;
          if (isA && xh === isoPrivB.infoHash) return false;
          if (isB && xh === isoPrivA.infoHash) return false;
          return byHash.has(xh);
        }).map((xh) => byHash.get(xh));
        return jsonResp({ data: rows.map((r) => ({ hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }] })) });
      }
      if (h === 'api.torbox.app' && path === '/v1/api/usenet/checkcached') {
        await wait(30);
        return filterUsenetCheck(init, allNzbs);
      }
      if (h === 'nzb-cfg.invalid' && path === '/api') {
        if (!spec.useNzb) { unexpectedUrls.push(u); return xmlResp(emptyRss(), 500); }
        const item = nzbById.get(`tt${p.searchParams.get('imdbid')}`);
        await wait(10);
        return xmlResp(nzbXml(item ? [item] : []));
      }
      if (h === 'extra-addon.invalid') {
        if (!spec.useAddon) { unexpectedUrls.push(u); return jsonResp({ error: 'unexpected addon' }, 500); }
        if (spec.addonDelayMs > 0) await wait(spec.addonDelayMs);
        const id = path.match(/tt\d+/)?.[0];
        if (!spec.addonNonEmpty) return jsonResp({ streams: [] });
        const row = addonById.get(id);
        return jsonResp({ streams: row ? [{ infoHash: row.infoHash, title: `${row.title}\n💾 20 GB 👤 300` }] : [] });
      }
      if (h === 'iso-addon-a.invalid') return jsonResp({ streams: [{ infoHash: isoPrivA.infoHash, title: isoPrivA.title }] });
      if (h === 'iso-addon-b.invalid') return jsonResp({ streams: [{ infoHash: isoPrivB.infoHash, title: isoPrivB.title }] });
      if (h === 'www.premiumize.me' && path === '/api/cache/check') {
        await wait(40);
        const items = p.searchParams.getAll('items[]');
        return jsonResp({ status: 'success', response: items.map((xh) => pmOnlyHashes.has(xh)) });
      }
      if (h === 'stremthru.13377001.xyz') {
        if (path.startsWith('/v0/torrents/')) return jsonResp({ data: {} });
        return jsonResp({ streams: [] });
      }
      if (['movies-api.accel.li', 'yts.lt', 'yts.mx'].includes(h)) return jsonResp({ status: 'ok', data: { movies: [] } });
      if (h === 'eztvx.to') return jsonResp({ torrents: [] });
      if (h === 'apibay.org') return jsonResp([]);
      if (h === 'solidtorrents.to') return jsonResp({ results: [] });
      if (h === 'api.knaben.org') return jsonResp({ hits: [] });
      if (h === 'torrents-csv.com') return jsonResp({ torrents: [] });
      if (h === 'comet.elfhosted.com') return jsonResp({ streams: [] });
      if (h === 'torrentsdb.com') return jsonResp({ streams: [] });
      if (h === 'addon.peerflix.mov') return jsonResp({ streams: [] });
      if (h === 'nyaa.si') return xmlResp(emptyRss());
      if (h === 'therarbg.to') return jsonResp({ results: [] });
      if (h === 'www.torrentdownloads.pro') return xmlResp(emptyRss());
      if (h === 'www.limetorrents.fun') return xmlResp(emptyRss());
      if (h === 'bitsearch.eu') return new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } });
      if (['v3.sg.media-imdb.com', 'api.tvmaze.com', 'query.wikidata.org'].includes(h)) return jsonResp({});

      unexpectedUrls.push(u);
      return jsonResp({ error: `unexpected unmocked url: ${u}` }, 500);
    };

    // Actual preset settings from web/src/presets.js with ZERO overrides.
    const presetSettings = spec.presetId ? presetById(spec.presetId).settings : {};
    const cfg = normalizeConfig({
      provider: 'torbox',
      providerKey: `syn-cfg-${configName}-${runIdx}`,
      disableUncached: true,
      preferredLang: spec.preferredLang,
      maxReturnPerQuality: 0,
      ...presetSettings,
      ...(spec.useCustomSort ? { sortOrder: ['resolution', 'quality', 'size', 'cached'] } : {}),
      ...(spec.useAddon ? { addons: ['https://extra-addon.invalid/manifest.json'] } : {}),
      ...(spec.useExtraProvider ? { extraProviders: [{ provider: 'premiumize', providerKey: `pm-cfg-${runIdx}` }] } : {}),
    });

    const manualExpectedIds = (id) => spec.expectedOrderKeys.map((k) => keyMapById.get(id)[k]);

    const coldMs = [];
    const warmFirstMs = [];
    const warmRepeatMs = [];
    const staleMs = [];
    const coldPct = [];
    const warmFirstPct = [];
    const warmRepeatPct = [];
    const stalePct = [];
    const uniqueCounts = [];
    const failures = [];
    const upstreamBound = [];
    let orderChecksOk = true;
    let firstPosOk = true;
    let duplicatesTotal = 0;
    let extraTotal = 0;
    let missingInitialTotal = 0;
    let sampleOrdered = null;

    const check = (phase, id, list, pctArr) => {
      const v = validateOrdered(list, manualExpectedIds(id));
      pctArr.push(v.completenessPct);
      duplicatesTotal += v.duplicates.length;
      extraTotal += v.extra.length;
      if (!v.firstMatches) firstPosOk = false;
      if (!v.ok) {
        orderChecksOk = false;
        if (phase === 'cold') missingInitialTotal += v.missing.length;
        failures.push(`${phase} ${id}: missing=${v.missing.length} extra=${v.extra.length} dup=${v.duplicates.length} firstOk=${v.firstMatches} orderOk=${v.orderMatches}`);
      }
      if (!sampleOrdered && phase === 'warm') {
        const inv = Object.fromEntries(Object.entries(keyMapById.get(id)).map(([k, h]) => [h, k]));
        sampleOrdered = v.actual.map((h) => inv[h] || h);
      }
      if (spec.useExtraProvider) {
        const pmHash = keyMapById.get(id).G5;
        const pmStream = list.find((s) => s.url.includes(pmHash));
        const tbStream = list.find((s) => s.url.includes(keyMapById.get(id).G0));
        if (!pmStream || !pmStream.url.includes('&p=1')) failures.push(`${phase} ${id}: PM-only G5 missing &p=1`);
        if (tbStream && tbStream.url.includes('&p=1')) failures.push(`${phase} ${id}: TorBox G0 wrongly routed to &p=1`);
      }
      return v;
    };

    for (let i = 0; i < coldIds.length; i += 5) {
      const wave = coldIds.slice(i, i + 5);
      const cRes = await Promise.all(wave.map(async (id) => {
        const t0 = performance.now();
        const list = await getStreams({ type: 'movie', id, cfg, baseUrl });
        return { id, ms: Math.round(performance.now() - t0), list };
      }));
      for (const r of cRes) {
        coldMs.push(r.ms);
        check('cold', r.id, r.list, coldPct);
      }
      const waveDeadline = Date.now() + 15_000;
      while (Date.now() < waveDeadline && !wave.every((id) => db.scrapes.get(id)?.found === expectedPubCount)) {
        await wait(50);
      }
      const missingWave = wave.filter((id) => db.scrapes.get(id)?.found !== expectedPubCount);
      if (missingWave.length) {
        failures.push(`cold wave DB snapshot incomplete: ${missingWave.join(',')}`);
      }
      if (spec.addonDelayMs > 0) {
        // Explicitly test uncached warm first request with delayed addon (upstream-bound).
        idxMod.clearPrivateAddonCache();
      }
      const wRes = await Promise.all(wave.map(async (id) => {
        const t0 = performance.now();
        const list = await getStreams({ type: 'movie', id, cfg, baseUrl });
        return { id, ms: Math.round(performance.now() - t0), list };
      }));
      for (const r of wRes) {
        warmFirstMs.push(r.ms);
        const v = check('warm', r.id, r.list, warmFirstPct);
        uniqueCounts.push(new Set(v.actual).size);
      }
      if (spec.addonDelayMs > 0) {
        const rRes = await Promise.all(wave.map(async (id) => {
          const t0 = performance.now();
          const list = await getStreams({ type: 'movie', id, cfg, baseUrl });
          return { id, ms: Math.round(performance.now() - t0), list };
        }));
        for (const r of rRes) {
          warmRepeatMs.push(r.ms);
          check('warm_repeat', r.id, r.list, warmRepeatPct);
        }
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
        check('stale', r.id, r.list, stalePct);
      }
    }

    // Cross-account isolation check.
    const cfgIsoA = normalizeConfig({ provider: 'torbox', providerKey: `iso-a-${configName}-${runIdx}`, disableUncached: true, addons: ['https://iso-addon-a.invalid/manifest.json'] });
    const cfgIsoB = normalizeConfig({ provider: 'torbox', providerKey: `iso-b-${configName}-${runIdx}`, disableUncached: true, addons: ['https://iso-addon-b.invalid/manifest.json'] });
    const [resA, resB] = await Promise.all([
      getStreams({ type: 'movie', id: isoId, cfg: cfgIsoA, baseUrl }),
      getStreams({ type: 'movie', id: isoId, cfg: cfgIsoB, baseUrl }),
    ]);
    const idsA = rawStableIdsOf(resA);
    const idsB = rawStableIdsOf(resB);
    let leaks = 0;
    if (idsA.includes(isoPrivB.infoHash) || idsB.includes(isoPrivA.infoHash)) leaks++;
    if (db.torrents.listForStremId(isoId).some((r) => r.infoHash === isoPrivA.infoHash || r.infoHash === isoPrivB.infoHash)) leaks++;

    const overallWarmArr = spec.addonDelayMs > 0 ? [...warmFirstMs, ...warmRepeatMs] : warmFirstMs;
    const stages = {
      cold: summarize(coldMs),
      warm: summarize(spec.addonDelayMs > 0 ? warmRepeatMs : warmFirstMs),
      ...(spec.addonDelayMs > 0 ? {
        warm_first_uncached_addon: summarize(warmFirstMs),
        warm_combined_incl_upstream: summarize(overallWarmArr),
      } : {}),
      stale: summarize(staleMs),
    };

    const initialCompletenessPct = avg(coldPct);
    const warmCompletenessPct = avg(warmFirstPct);
    const eventualCompletenessPct = avg(spec.addonDelayMs > 0 ? warmRepeatPct : warmFirstPct);
    const staleCompletenessPct = avg(stalePct);

    if (unexpectedUrls.length > 0) failures.push(`unexpected mock URLs (${unexpectedUrls.length}): ${unexpectedUrls.slice(0, 5).join(', ')}`);
    if (stages.cold.p95Ms > 2000) failures.push(`cold p95 ${stages.cold.p95Ms}ms > 2000ms`);
    if (stages.warm.p95Ms > 500) failures.push(`warm p95 ${stages.warm.p95Ms}ms > 500ms`);
    if (spec.addonDelayMs > 0 && stages.warm_first_uncached_addon.p95Ms > 500) {
      const combTag = stages.warm_combined_incl_upstream.p95Ms > 500 ? ' [COMBINED_WARM_SLA_FAIL_UPSTREAM_BOUND]' : '';
      upstreamBound.push(`warm_first_uncached_addon p95=${stages.warm_first_uncached_addon.p95Ms}ms (addon delay ${spec.addonDelayMs}ms > 500ms; warm_combined_incl_upstream p95=${stages.warm_combined_incl_upstream.p95Ms}ms${combTag}, warm repeat p95=${stages.warm.p95Ms}ms; #1 ADDON preserved)`);
    }
    if (leaks > 0) failures.push(`cross-account or SQLite leaks detected: ${leaks}`);

    console.log(JSON.stringify({
      config: configName,
      run: runIdx,
      unexpectedRequests: unexpectedUrls.length,
      stages,
      initialCompletenessPct,
      warmCompletenessPct,
      eventualCompletenessPct,
      staleCompletenessPct,
      uniqueValidAvg: avg(uniqueCounts),
      duplicatesTotal,
      extraTotal,
      missingInitialTotal,
      firstPosOk,
      orderChecksOk,
      expectedOrderKeys: spec.expectedOrderKeys,
      sampleOrderedKeys: sampleOrdered,
      leaks,
      upstreamBound,
      failures,
    }));
    process.exit(0);
  } finally {
    adminSaveIndexers({ newznab: [], torznab: [] });
  }
}

function execWorker(configName, runIdx) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [SELF, '--worker', configName, String(runIdx)], {
      encoding: 'utf8',
      timeout: 180_000,
      maxBuffer: 4 * 1024 * 1024,
    }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`${configName}#${runIdx}: ${err.message}\n${stderr}`));
      const lastLine = stdout.trim().split('\n').at(-1);
      try {
        resolve(JSON.parse(lastLine));
      } catch (parseErr) {
        reject(new Error(`${configName}#${runIdx}: invalid JSON output: ${lastLine} (${parseErr.message})`));
      }
    });
  });
}

if (process.argv[2] === '--worker') {
  await runWorker(process.argv[3], Number(process.argv[4]));
} else {
  const reportOnly = process.argv.includes('--report-only');
  const cfgFlagIdx = process.argv.indexOf('--configs');
  const configs = cfgFlagIdx >= 0 && process.argv[cfgFlagIdx + 1]
    ? process.argv[cfgFlagIdx + 1].split(',').map((s) => s.trim()).filter(Boolean)
    : ALL_CONFIGS;

  const jobs = configs.flatMap((c) => Array.from({ length: RUNS }, (_, i) => ({ config: c, run: i + 1 })));
  const raw = [];
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, async () => {
    while (cursor < jobs.length) {
      const job = jobs[cursor++];
      raw.push(await execWorker(job.config, job.run));
    }
  }));

  const summary = [];
  let totalFailures = 0;
  for (const config of configs) {
    const runs = raw.filter((x) => x.config === config).sort((a, b) => a.run - b.run);
    const stageNames = [...new Set(runs.flatMap((x) => Object.keys(x.stages)))];
    const agg = {};
    for (const st of stageNames) {
      const p95s = runs.map((x) => x.stages[st].p95Ms);
      const medians = runs.map((x) => x.stages[st].medianMs);
      const maxes = runs.map((x) => x.stages[st].maxMs);
      agg[st] = {
        sampleSizePerRun: runs[0].stages[st].count,
        statisticallyMeaningfulP95: runs.every((x) => x.stages[st].statisticallyMeaningfulP95),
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
      config,
      runs: RUNS,
      status: failures.length ? 'FAIL' : upstreamBound.length ? 'PASS_WITH_UPSTREAM_BOUND' : 'PASS',
      unexpectedRequests: runs.reduce((a, b) => a + b.unexpectedRequests, 0),
      leaks: runs.reduce((a, b) => a + b.leaks, 0),
      duplicates: runs.reduce((a, b) => a + b.duplicatesTotal, 0),
      extra: runs.reduce((a, b) => a + b.extraTotal, 0),
      missingInitial: runs.reduce((a, b) => a + b.missingInitialTotal, 0),
      firstPosOk: runs.every((x) => x.firstPosOk),
      orderChecksOk: runs.every((x) => x.orderChecksOk),
      expectedOrderKeys: runs[0].expectedOrderKeys,
      sampleOrderedKeys: runs[0].sampleOrderedKeys,
      stages: agg,
      ...(agg.warm_combined_incl_upstream ? {
        combinedWarmSla: {
          targetMs: 500,
          actualAvgP95Ms: agg.warm_combined_incl_upstream.avgP95,
          actualWorstP95Ms: agg.warm_combined_incl_upstream.worstP95,
          status: agg.warm_combined_incl_upstream.worstP95 <= 500 ? 'PASS' : 'FAIL_UPSTREAM_BOUND',
        },
      } : {}),
      initialCompletenessPctAvg: avg(runs.map((x) => x.initialCompletenessPct)),
      warmCompletenessPctAvg: avg(runs.map((x) => x.warmCompletenessPct)),
      eventualCompletenessPctAvg: avg(runs.map((x) => x.eventualCompletenessPct)),
      staleCompletenessPctAvg: avg(runs.map((x) => x.staleCompletenessPct)),
      uniqueValidAvg: avg(runs.map((x) => x.uniqueValidAvg)),
      upstreamBound,
      failures,
    });
  }

  console.log(JSON.stringify({ timestamp: new Date().toISOString(), sampleSize: SAMPLE_SIZE, runs: RUNS, reportOnly, totalFailures, summary }, null, 2));
  if (!reportOnly && totalFailures > 0) process.exit(1);
}
