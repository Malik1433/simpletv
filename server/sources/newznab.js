// Newznab Usenet indexer source (SceneNZBs, NZBGeek, HouseOfUsenet, NZBPlanet, etc.).
// NZB URLs contain indexer API keys, so they are NEVER placed in Stremio stream URLs
// or saved to the public torrents database. Instead, each NZB URL is registered in a
// bounded in-memory map keyed by its 32-char MD5 hex hash (the exact hash format
// TorBox /v1/api/usenet/checkcached expects).

import crypto from 'node:crypto';
import { HOUR, decodeXml as decode, createHostGuard, noteSourceCacheHit, awaitCoalesced, traceHttpExecution, recordSourceValidationError } from './util.js';
import { getIndexersRuntimeConfig } from '../billing.js';
import { assertPublicUrl } from '../ssrf.js';

const REGISTRY_TTL = 6 * HOUR;
const REGISTRY_MAX = 10_000;
const nzbRegistry = new Map(); // md5 -> { url, title, exp }
const responseCache = new Map(); // scope:queryUrl -> { value, exp }
const inFlight = new Map(); // scope:queryUrl -> Promise<string>
const hostGuards = new Map(); // scope:hostname -> HostGuard

function guardFor(host, { trusted = true } = {}) {
  const hostKey = String(host || 'newznab').toLowerCase();
  const scopeKey = `${trusted ? 'admin' : 'user'}:${hostKey}`;
  if (!hostGuards.has(scopeKey)) {
    hostGuards.set(scopeKey, createHostGuard(`newznab:${scopeKey}`, {
      maxConcurrent: 2,
      minGapMs: 150,
      baseCooldownMs: 60_000,
      maxCooldownMs: 300_000,
      publicSourceId: 'newznab',
      exposeInHealth: Boolean(trusted),
    }));
  }
  return hostGuards.get(scopeKey);
}

export function clearNewznabCache() {
  responseCache.clear();
  inFlight.clear();
}

export function registerNzb(url, title = '', preferredHash = '', byImdb = false) {
  const cleanUrl = String(url || '').trim();
  const cleanHash = String(preferredHash || '').trim().toLowerCase();
  const nzbHash = /^[a-f0-9]{32}$/.test(cleanHash)
    ? cleanHash
    : crypto.createHash('md5').update(cleanUrl).digest('hex');
  if (nzbRegistry.size >= REGISTRY_MAX && !nzbRegistry.has(nzbHash)) {
    nzbRegistry.delete(nzbRegistry.keys().next().value);
  }
  nzbRegistry.set(nzbHash, { url: cleanUrl, title: String(title || '').trim(), byImdb: Boolean(byImdb), exp: Date.now() + REGISTRY_TTL });
  return nzbHash;
}

export function getNzbEntry(hash) {
  const h = String(hash || '').toLowerCase();
  const entry = nzbRegistry.get(h);
  if (!entry || entry.exp <= Date.now()) {
    if (entry) nzbRegistry.delete(h);
    return null;
  }
  return { url: entry.url, title: entry.title, ...(entry.byImdb ? { byImdb: true } : {}) };
}

function tag(xml, name) {
  const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? decode(m[1]).trim() : '';
}

function attrs(xml) {
  const out = {};
  for (const m of xml.matchAll(/<(?:newznab|torznab):attr\s+name="([^"]+)"\s+value="([^"]*)"\s*\/?>/gi)) {
    out[m[1].toLowerCase()] = decode(m[2]);
  }
  return out;
}

function extractEnclosureUrl(xml) {
  const m = xml.match(/<enclosure[^>]*\burl="([^"]+)"/i);
  return m ? decode(m[1]).trim() : '';
}

const md5 = (s) => crypto.createHash('md5').update(String(s)).digest('hex');

/** Alternative MD5 hashes TorBox uses to match Usenet cache entries across indexers. */
export function usenetAltHashes(rawUrl, title = '', primaryHash = '') {
  const out = new Set();
  const cleanTitle = String(title || '').trim();
  if (cleanTitle) {
    out.add(md5(cleanTitle));
  }
  const cleanUrl = String(rawUrl || '').trim();
  if (cleanUrl) {
    try {
      const u = new URL(cleanUrl);
      const norm = u.origin + u.pathname;
      out.add(md5(norm));
      out.add(md5(norm.toLowerCase()));
    } catch {
      // ignore malformed URLs
    }
  }
  const primary = String(primaryHash || '').toLowerCase();
  if (primary) out.delete(primary);
  return [...out];
}

/** Newznab RSS XML -> per-user Usenet result objects with MD5 nzbHash (no raw URL exposed). */
export function parseNewznab(xml, label = 'Usenet', { byImdb = false } = {}) {
  const items = String(xml || '').match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
  const out = [];
  for (const it of items) {
    const title = tag(it, 'title');
    if (!title) continue;
    const rawUrl = extractEnclosureUrl(it) || tag(it, 'link');
    if (!/^https?:\/\//i.test(rawUrl)) continue;
    const a = attrs(it);
    const encLen = (it.match(/<enclosure[^>]*\blength="(\d+)"/i) || [])[1];
    const size = Number(a.size || tag(it, 'size') || encLen) || 0;
    const grabs = Number(a.grabs) || 0;
    const nzbHash = registerNzb(rawUrl, title, '', byImdb);
    const altHashes = usenetAltHashes(rawUrl, title, nzbHash);
    out.push({
      kind: 'usenet',
      nzbHash,
      infoHash: nzbHash,
      title,
      size,
      seeders: grabs,
      source: label,
      scope: 'user',
      ...(altHashes.length ? { altHashes } : {}),
      ...(byImdb ? { byImdb: true } : {}),
    });
  }
  return out;
}

function withApiKey(rawUrl, apiKey) {
  if (!apiKey) return rawUrl;
  try {
    const u = new URL(rawUrl);
    u.searchParams.set('apikey', apiKey);
    return u.toString();
  } catch {
    return rawUrl;
  }
}

export function newznabEndpoints(userList = []) {
  const out = [];
  const seen = new Set();
  for (const raw of String(process.env.NEWZNAB_URLS || '').split(',')) {
    const clean = raw.trim();
    if (!/^https?:\/\//i.test(clean) || seen.has(clean)) continue;
    seen.add(clean);
    let host = 'Newznab';
    try { host = new URL(clean).hostname; } catch { /* ignore */ }
    out.push({ url: clean, name: `Usenet|${host}`, trusted: true });
  }
  const stored = getIndexersRuntimeConfig().newznab || [];
  for (const entry of stored) {
    if (!entry?.url || !/^https?:\/\//i.test(entry.url)) continue;
    const url = withApiKey(entry.url, entry.apiKey);
    if (seen.has(url)) continue;
    seen.add(url);
    out.push({ url, name: entry.name ? `Usenet|${entry.name}` : 'Usenet', trusted: true });
  }
  for (const entry of Array.isArray(userList) ? userList : []) {
    if (!entry?.url || !/^https?:\/\//i.test(entry.url)) continue;
    const url = withApiKey(entry.url, entry.apiKey);
    if (seen.has(url)) continue;
    seen.add(url);
    let label = entry.name ? `Usenet|${entry.name}` : '';
    if (!label) {
      try { label = `Usenet|${new URL(entry.url).hostname}`; } catch { label = 'Usenet'; }
    }
    out.push({ url, name: label, trusted: false });
  }
  return out;
}

async function query(endpoint, params, { trusted = true } = {}) {
  const url = new URL(endpoint);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
  }
  const key = url.toString();
  if (!trusted) {
    try {
      await assertPublicUrl(key);
    } catch (err) {
      recordSourceValidationError();
      throw err;
    }
  }
  const cacheKey = `${trusted ? 'T' : 'U'}:${key}`;
  const hit = responseCache.get(cacheKey);
  if (hit && hit.exp > Date.now()) {
    noteSourceCacheHit();
    return hit.value;
  }
  if (inFlight.has(cacheKey)) return awaitCoalesced(inFlight.get(cacheKey));
  const work = guardFor(url.hostname, { trusted }).run(() => traceHttpExecution(async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3500);
    try {
      const res = await fetch(url, {
        signal: ctrl.signal,
        ...(trusted ? {} : { redirect: 'manual' }),
        headers: { accept: 'application/rss+xml, application/xml, text/xml' },
      });
      if (!trusted && res.status >= 300 && res.status < 400) throw new Error('Newznab redirects not allowed');
      // Never include the URL (which carries apikey) in thrown error messages.
      if (!res.ok) {
        const err = new Error(`Newznab HTTP ${res.status}`);
        err.status = res.status;
        const ra = Number(res.headers?.get?.('retry-after'));
        if (Number.isFinite(ra) && ra > 0) err.retryAfterMs = ra * 1000;
        throw err;
      }
      const text = await res.text();
      if (responseCache.size >= 500) responseCache.delete(responseCache.keys().next().value);
      responseCache.set(cacheKey, { value: text, exp: Date.now() + HOUR });
      return text;
    } finally {
      clearTimeout(timer);
    }
  })).finally(() => inFlight.delete(cacheKey));
  inFlight.set(cacheKey, work);
  return work;
}

export default {
  id: 'newznab',
  perUser: true,
  tasks: (ctx) => {
    if (!ctx.user?.usenetEnabled) return [];
    const imdbDigits = String(ctx.imdbId || '').replace(/^tt/i, '');
    return newznabEndpoints(ctx.user?.userNewznab || []).map(({ url: ep, name, trusted }) => ({
      label: trusted ? 'newznab:admin' : 'newznab:user',
      run: async () => {
        const qOpts = { trusted };
        if (ctx.type === 'movie') {
          const byId = imdbDigits
            ? parseNewznab(await query(ep, { t: 'movie', imdbid: imdbDigits }, qOpts), name, { byImdb: true })
            : [];
          if (byId.length) return byId;
          const q = ctx.movieQueries?.[0] || ctx.name;
          return q ? parseNewznab(await query(ep, { t: 'search', q }, qOpts), name) : [];
        }
        if (imdbDigits) {
          const [epXml, seasonXml] = await Promise.all([
            query(ep, { t: 'tvsearch', imdbid: imdbDigits, season: Number(ctx.season), ep: Number(ctx.episode) }, qOpts),
            query(ep, { t: 'tvsearch', imdbid: imdbDigits, season: Number(ctx.season) }, qOpts).catch(() => ''),
          ]);
          const byId = [
            ...parseNewznab(epXml, name, { byImdb: true }),
            ...(seasonXml ? parseNewznab(seasonXml, name, { byImdb: true }) : []),
          ];
          if (byId.length) return byId;
        }
        return ctx.episodeQuery
          ? parseNewznab(await query(ep, { t: 'tvsearch', q: ctx.episodeQuery }, qOpts), name)
          : [];
      },
    }));
  },
};
