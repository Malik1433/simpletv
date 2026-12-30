// Expanded 12-configuration synthetic benchmark suite for SimpleTV.
// Strictly mocks EVERY active public source host, TorBox library mode, Newznab,
// extra Stremio addons, Premiumize, and StremThru. Any unexpected URL FAILS the run.
// Each configuration runs 3 independent times with N = 20 samples per latency stage
// (cold, warm, stale). Workers exit immediately via process.exit(0) keeping mock fetch
// active so zero background HTTP calls ever leak to the live network.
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

function specFor(name, presetById) {
  const base = { useNzb: false, useAddon: false, addonDelayMs: 0, addonNonEmpty: false, useExtraProvider: false, useCustomSort: false, presetId: null, preferredLang: ['german'], langToken: 'German', expectQualityLead: false };
  switch (name) {
    case 'default_torbox':
      return { ...base };
    case 'torbox_newznab':
      return { ...base, useNzb: true };
    case 'torbox_extra_addon':
      return { ...base, useNzb: true, useAddon: true, addonDelayMs: 0, addonNonEmpty: false };
    case 'torbox_delayed_addon':
      return { ...base, useNzb: true, useAddon: true, addonDelayMs: 700, addonNonEmpty: true };
    case 'torbox_custom_sort':
      return { ...base, useNzb: true, useCustomSort: true };
    case 'torbox_extra_provider':
      return { ...base, useNzb: true, useExtraProvider: true };
    case 'torbox_all_combined':
      return { ...base, useNzb: true, useAddon: true, addonDelayMs: 0, addonNonEmpty: true, useExtraProvider: true, useCustomSort: true };
    case 'preset_german_first':
      return { ...base, useNzb: true, presetId: 'german', preferredLang: presetById('german').settings.preferredLang, langToken: 'German' };
    case 'preset_hindi_first':
      return { ...base, useNzb: true, presetId: 'hindi', preferredLang: presetById('hindi').settings.preferredLang, langToken: 'Hindi' };
    case 'preset_urdu_first':
      return { ...base, useNzb: true, presetId: 'urdu', preferredLang: presetById('urdu').settings.preferredLang, langToken: 'Urdu' };
    case 'preset_best_quality':
      return { ...base, useNzb: true, presetId: 'best', preferredLang: [], langToken: 'German', expectQualityLead: true };
    case 'preset_instant_only':
      return { ...base, useNzb: true, presetId: 'instant', preferredLang: presetById('instant').settings.preferredLang, langToken: 'Hindi' };
    default:
      throw new Error(`Unknown config: ${name}`);
  }
}

async function runWorker(configName, runIdx) {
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
    const pmOnlyHashes = new Set();

    allIds.forEach((id, i) => {
      const rows = Array.from({ length: 6 }, (_, j) => {
        const infoHash = makeHash(cfgIdx * 100000 + runIdx * 10000 + i * 10 + j + 1);
        const isTop = j === 0;
        const qual = spec.expectQualityLead && isTop ? 'BluRay.REMUX.DV.Atmos' : 'WEB-DL';
        const res = isTop || (j % 2 === 0 && i % 2 === 0) ? '2160p' : '1080p';
        const lang = isTop || j < 3 ? spec.langToken : 'French';
        const size = isTop ? 8_000_000_000 : (j + 1) * 1_000_000_000;
        const row = {
          infoHash,
          title: `CfgBench${cfgIdx}.${id.slice(-2)}.2024.${res}.${qual}.${lang}.G${j}.mkv`,
          size,
          seeders: 10 + j,
          source: 'Torrentio',
        };
        byHash.set(infoHash, row);
        if (spec.useExtraProvider && j === 5) pmOnlyHashes.add(infoHash);
        return row;
      });
      fixtures.set(id, rows);
      const nUrl = `https://nzb-cfg.invalid/get?id=${id}&apikey=syn-key`;
      nzbById.set(id, {
        url: nUrl,
        hash: md5(nUrl),
        title: `CfgBench${cfgIdx}.${id.slice(-2)}.2024.2160p.${spec.langToken}.NZB.Mock${id}.mkv`,
        size: 3_000_000_000,
      });
      const aHash = makeHash(cfgIdx * 100000 + runIdx * 10000 + 8000 + i);
      const aRow = {
        infoHash: aHash,
        title: `CfgBench${cfgIdx}.${id.slice(-2)}.2024.2160p.BluRay.REMUX.${spec.langToken}.Addon${i}.mkv`,
        size: 20_000_000_000,
        seeders: 5,
      };
      addonById.set(id, aRow);
      if (spec.addonNonEmpty) byHash.set(aHash, aRow);
      if (id.startsWith('tt7')) {
        db.titles.put(`movie:${id}`, { name: `CfgBench${cfgIdx} ${id.slice(-2)}`, year: 2024 });
        db.torrents.saveForStremId(id, rows);
        db.scrapes.record(id, rows.length, Date.now() - 2 * 3600_000);
      }
    });
    const allNzbs = [...nzbById.values()];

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
        return jsonResp({ streams: fixtures.get(id) || [] });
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
          if (pmOnlyHashes.has(xh)) return false;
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
        return jsonResp({ streams: row ? [{ infoHash: row.infoHash, title: `${row.title}\n💾 20 GB 👤 5` }] : [] });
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

    const presetSettings = spec.presetId ? presetById(spec.presetId).settings : {};
    const cfg = normalizeConfig({
      provider: 'torbox',
      providerKey: `syn-cfg-${configName}-${runIdx}`,
      disableUncached: true,
      preferredLang: spec.preferredLang,
      maxReturnPerQuality: 0,
      ...presetSettings,
      // Ensure quality/sortOrder overrides match spec; keep preset disableUncached if preset set it.
      ...(spec.presetId ? {} : { maxReturnPerQuality: 0 }),
      ...(spec.presetId === 'best' ? { maxReturnPerQuality: 10 } : {}),
      ...(spec.useCustomSort ? { sortOrder: ['resolution', 'quality', 'size', 'cached'] } : {}),
      ...(spec.useAddon ? { addons: ['https://extra-addon.invalid/manifest.json'] } : {}),
      ...(spec.useExtraProvider ? { extraProviders: [{ provider: 'premiumize', providerKey: `pm-cfg-${runIdx}` }] } : {}),
    });

    const { enrich } = await import('../server/pipeline/enrich.js');
    const { dedupe } = await import('../server/pipeline/dedupe.js');
    const { applyFilters } = await import('../server/pipeline/filter.js');
    const { sortStreams } = await import('../server/pipeline/sort.js');
    const { limitStreams } = await import('../server/pipeline/limit.js');

    const expectedIdsFor = (id) => {
      const pool = fixtures.get(id).filter((r) => !(pmOnlyHashes.has(r.infoHash) && cfg.disableUncached && !spec.useExtraProvider));
      const allCandidates = [...pool];
      if (spec.useNzb) {
        const n = nzbById.get(id);
        allCandidates.push({ kind: 'usenet', nzbHash: n.hash, infoHash: n.hash, title: n.title, size: n.size, seeders: 10, source: 'Newznab' });
      }
      if (spec.useAddon && spec.addonNonEmpty) allCandidates.push(addonById.get(id));
      const cmap = new Map(allCandidates.map((c) => [c.kind === 'usenet' ? c.nzbHash : c.infoHash, true]));
      const fmap = new Map(allCandidates.filter((c) => c.kind !== 'usenet').map((c) => [c.infoHash, [{ id: 1, name: c.title, size: c.size }]]));
      const parsed = enrich(allCandidates, { cachedMap: cmap, filesMap: fmap });
      const ordered = sortStreams(applyFilters(dedupe(parsed, cfg.dedupeMode || 'smart'), cfg, { isEpisode: false }), cfg);
      return limitStreams(ordered, { maxPerResolution: cfg.maxReturnPerQuality, maxTotal: cfg.maxTotalResults })
        .map((t) => (t.kind === 'usenet' ? t.nzbHash : t.infoHash))
        .sort();
    };

    const coldMs = [];
    const warmMs = [];
    const warmRepeatMs = [];
    const staleMs = [];
    const coldPct = [];
    const warmPct = [];
    const stalePct = [];
    const uniqueCounts = [];
    const failures = [];
    const upstreamBound = [];
    let rankCheckOk = true;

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
      const waveDeadline = Date.now() + 15_000;
      while (Date.now() < waveDeadline && !wave.every((id) => db.scrapes.get(id)?.found === 6)) {
        await wait(50);
      }
      const missingWave = wave.filter((id) => db.scrapes.get(id)?.found !== 6);
      if (missingWave.length) {
        failures.push(`cold wave DB snapshot incomplete: ${missingWave.join(',')}`);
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
        if (spec.addonNonEmpty && r.list.length) {
          const addonHash = addonById.get(r.id).infoHash;
          if (!got.includes(addonHash)) rankCheckOk = false;
          if ((spec.useCustomSort || spec.expectQualityLead) && !r.list[0].url.includes(addonHash)) {
            rankCheckOk = false;
          }
        }
        if (spec.useExtraProvider) {
          const pmHash = fixtures.get(r.id)[5].infoHash;
          const pmStream = r.list.find((s) => s.url.includes(pmHash));
          if (!pmStream || !pmStream.url.includes('&p=1')) rankCheckOk = false;
        }
      }
      // Measure true warm repeat (after privateAddonCache populated on delayed addon).
      if (spec.addonDelayMs > 0) {
        const rRes = await Promise.all(wave.map(async (id) => {
          const t0 = performance.now();
          const list = await getStreams({ type: 'movie', id, cfg, baseUrl });
          return { id, ms: Math.round(performance.now() - t0), list };
        }));
        for (const r of rRes) {
          warmRepeatMs.push(r.ms);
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
        stalePct.push(matchPct(stableIdsOf(r.list), expectedIdsFor(r.id)));
      }
    }

    // Cross-account isolation check (uses separate addon URLs per account).
    const cfgIsoA = normalizeConfig({ provider: 'torbox', providerKey: `iso-a-${configName}-${runIdx}`, disableUncached: true, addons: ['https://iso-addon-a.invalid/manifest.json'] });
    const cfgIsoB = normalizeConfig({ provider: 'torbox', providerKey: `iso-b-${configName}-${runIdx}`, disableUncached: true, addons: ['https://iso-addon-b.invalid/manifest.json'] });
    const [resA, resB] = await Promise.all([
      getStreams({ type: 'movie', id: isoId, cfg: cfgIsoA, baseUrl }),
      getStreams({ type: 'movie', id: isoId, cfg: cfgIsoB, baseUrl }),
    ]);
    const idsA = stableIdsOf(resA);
    const idsB = stableIdsOf(resB);
    let leaks = 0;
    if (idsA.includes(isoPrivB.infoHash) || idsB.includes(isoPrivA.infoHash)) leaks++;
    if (db.torrents.listForStremId(isoId).some((r) => r.infoHash === isoPrivA.infoHash || r.infoHash === isoPrivB.infoHash)) leaks++;

    const stages = {
      cold: summarize(coldMs),
      warm: summarize(spec.addonDelayMs > 0 ? warmRepeatMs : warmMs),
      ...(spec.addonDelayMs > 0 ? { warm_first_uncached_addon: summarize(warmMs) } : {}),
      stale: summarize(staleMs),
    };
    const initialCompletenessPct = avg(coldPct);
    const eventualCompletenessPct = avg(warmPct);
    const staleCompletenessPct = avg(stalePct);
    const uniqueValidAvg = avg(uniqueCounts);

    if (unexpectedUrls.length > 0) failures.push(`unexpected mock URLs (${unexpectedUrls.length}): ${unexpectedUrls.slice(0, 5).join(', ')}`);
    if (stages.cold.p95Ms > 2000) failures.push(`cold p95 ${stages.cold.p95Ms}ms > 2000ms`);
    if (stages.warm.p95Ms > 500) failures.push(`warm p95 ${stages.warm.p95Ms}ms > 500ms`);
    if (spec.addonDelayMs > 0 && stages.warm_first_uncached_addon.p95Ms > 500) {
      upstreamBound.push(`warm_first_uncached_addon p95=${stages.warm_first_uncached_addon.p95Ms}ms (addon delay ${spec.addonDelayMs}ms > 500ms; higher-ranked REMUX preserved, warm repeat p95=${stages.warm.p95Ms}ms)`);
    }
    if (eventualCompletenessPct < 100) failures.push(`eventual completeness ${eventualCompletenessPct}% < 100%`);
    if (!rankCheckOk) failures.push('sort/provider-priority/addon ranking assertion failed');
    if (leaks > 0) failures.push(`cross-account or SQLite leaks detected: ${leaks}`);

    console.log(JSON.stringify({
      config: configName,
      run: runIdx,
      unexpectedRequests: unexpectedUrls.length,
      stages,
      initialCompletenessPct,
      eventualCompletenessPct,
      staleCompletenessPct,
      uniqueValidAvg,
      leaks,
      rankCheckOk,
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
      stages: agg,
      initialCompletenessPctAvg: avg(runs.map((x) => x.initialCompletenessPct)),
      eventualCompletenessPctAvg: avg(runs.map((x) => x.eventualCompletenessPct)),
      staleCompletenessPctAvg: avg(runs.map((x) => x.staleCompletenessPct)),
      uniqueValidAvg: avg(runs.map((x) => x.uniqueValidAvg)),
      rankCheckOk: runs.every((x) => x.rankCheckOk),
      upstreamBound,
      failures,
    });
  }

  console.log(JSON.stringify({ timestamp: new Date().toISOString(), sampleSize: SAMPLE_SIZE, runs: RUNS, reportOnly, totalFailures, summary }, null, 2));
  if (!reportOnly && totalFailures > 0) process.exit(1);
}
