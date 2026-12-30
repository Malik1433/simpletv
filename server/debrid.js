import { inspectTracks } from './track-probe.js';
import { accountTag } from './account-tag.js';
// Debrid providers. Each provider implements:
//   checkCached(hashes) -> Map<hash, boolean|null>   (null = provider can't tell)
//   resolve(infoHash, { season, episode }) -> direct HTTPS URL (throws if not ready)

import { fetchJson } from './http.js';
import { pickFile } from './parse.js';
import { createLimiter, createBreaker, RateLimitError } from './ratelimit.js';
import { usenetAltHashes } from './sources/newznab.js';
import { inc, observe } from './metrics.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const magnet = (h) => `magnet:?xt=urn:btih:${h}`;
const form = (obj) => new URLSearchParams(obj).toString();

export class NotReadyError extends Error {
  constructor(msg = 'Torrent is not cached yet; it was added to your debrid account. Try again shortly.') {
    super(msg);
    this.code = 'NOT_READY';
  }
}

export class NoVideoError extends Error {
  constructor(msg = 'No playable video file for this episode was found in the torrent.') {
    super(msg);
    this.code = 'NO_VIDEO';
    this.status = 422;
  }
}

// ---------------- Real-Debrid ----------------
const realdebrid = (key) => {
  const base = 'https://api.real-debrid.com/rest/1.0';
  const auth = { authorization: `Bearer ${key}` };
  const post = (p, body) =>
    fetchJson(base + p, { method: 'POST', headers: { ...auth, 'content-type': 'application/x-www-form-urlencoded' }, body: form(body) });
  const get = (p) => fetchJson(base + p, { headers: auth });
  return {
    // RD removed instantAvailability in late 2024; cache state is unknown.
    async checkCached(hashes) {
      return new Map(hashes.map((h) => [h, null]));
    },
    async resolve(hash, ep) {
      const existing = (await get('/torrents?limit=100')) || [];
      let id = existing.find((t) => t.hash?.toLowerCase() === hash)?.id;
      if (!id) id = (await post('/torrents/addMagnet', { magnet: magnet(hash) })).id;
      let info = await get(`/torrents/info/${id}`);
      for (let i = 0; i < 10 && info.status === 'magnet_conversion'; i++) {
        await sleep(1000);
        info = await get(`/torrents/info/${id}`);
      }
      if (info.status === 'waiting_files_selection') {
        const files = info.files.map((f) => ({ id: f.id, name: f.path.split('/').pop(), path: f.path, size: f.bytes }));
        const file = pickFile(files, { ...ep, strict: true });
        if (!file) throw new NoVideoError();
        await post(`/torrents/selectFiles/${id}`, { files: String(file.id) });
        await sleep(1500);
        info = await get(`/torrents/info/${id}`);
      }
      if (info.status !== 'downloaded' || !info.links?.length) throw new NotReadyError();
      const selected = info.files.filter((f) => f.selected === 1);
      const files = selected.map((f, i) => ({ idx: i, name: f.path.split('/').pop(), path: f.path, size: f.bytes }));
      const file = pickFile(files, { ...ep, strict: true });
      if (!file) throw new NoVideoError();
      const link = info.links[file.idx];
      if (!link) throw new NoVideoError('Selected file has no matching download link.');
      const un = await post('/unrestrict/link', { link });
      return un.download;
    },
    async listLibrary() {
      const rows = (await get('/torrents?limit=50')) || [];
      return rows
        .filter((t) => t.status === 'downloaded' && t.hash)
        .map((t) => ({ hash: String(t.hash).toLowerCase(), name: t.filename || t.hash, size: Number(t.bytes) || 0 }));
    },
  };
};

// ---------------- AllDebrid ----------------
const alldebrid = (key) => {
  const base = 'https://api.alldebrid.com';
  const qs = (o) => form({ agent: 'simpletv', ...o });
  const headers = { authorization: `Bearer ${key}` };
  const call = async (path, params = {}, method = 'GET', body) => {
    const data = await fetchJson(`${base}${path}?${qs(params)}`, { headers, method, body });
    if (data?.status !== 'success') throw new Error(data?.error?.message || 'AllDebrid error');
    return data.data;
  };
  const flatten = (nodes, prefix = '') =>
    (nodes || []).flatMap((n) => (n.e ? flatten(n.e, `${prefix}${n.n}/`) : [{ name: n.n, path: prefix + n.n, size: n.s, link: n.l }]));
  return {
    async checkCached(hashes) {
      return new Map(hashes.map((h) => [h, null]));
    },
    async resolve(hash, ep) {
      const up = await call('/v4/magnet/upload', { 'magnets[]': hash });
      const m = up.magnets?.[0];
      if (!m || m.error) throw new Error(m?.error?.message || 'AllDebrid upload failed');
      if (!m.ready) {
        const st = await call('/v4.1/magnet/status', { id: m.id });
        const s = st.magnets?.[0] || st.magnets;
        if (s?.statusCode !== 4) throw new NotReadyError();
      }
      const filesData = await call('/v4/magnet/files', { 'id[]': m.id });
      const files = flatten(filesData.magnets?.[0]?.files);
      const file = pickFile(files, { ...ep, strict: true });
      if (!file) throw new NoVideoError();
      if (!file.link) throw new NotReadyError();
      const un = await call('/v4/link/unlock', { link: file.link });
      return un.link;
    },
  };
};

// ---------------- Premiumize ----------------
const pmCheckCache = new Map(); // `${tag}:${hash}` -> { cached, exp }
const PM_CACHE_TTL = 30_000;

const premiumize = (key) => {
  const base = 'https://www.premiumize.me/api';
  const tag = accountTag('premiumize', key);
  return {
    async checkCached(hashes) {
      const out = new Map();
      const now = Date.now();
      const missing = [];
      for (const h of hashes) {
        const hit = pmCheckCache.get(`${tag}:${h}`);
        if (hit && hit.exp > now) out.set(h, hit.cached);
        else missing.push(h);
      }
      const chunks = [];
      for (let i = 0; i < missing.length; i += 100) chunks.push(missing.slice(i, i + 100));
      await Promise.all(
        chunks.map(async (chunk) => {
          const q = chunk.map((h) => `items[]=${h}`).join('&');
          try {
            const data = await fetchJson(`${base}/cache/check?apikey=${encodeURIComponent(key)}&${q}`);
            const exp = Date.now() + PM_CACHE_TTL;
            chunk.forEach((h, j) => {
              const cached = Boolean(data?.response?.[j]);
              out.set(h, cached);
              setBounded(pmCheckCache, `${tag}:${h}`, { cached, exp }, 10000);
            });
          } catch {
            chunk.forEach((h) => out.set(h, null));
          }
        }),
      );
      return out;
    },
    async resolve(hash, ep) {
      const data = await fetchJson(`${base}/transfer/directdl?apikey=${encodeURIComponent(key)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: form({ src: magnet(hash) }),
      });
      if (data?.status !== 'success' || !data.content?.length) {
        await fetchJson(`${base}/transfer/create?apikey=${encodeURIComponent(key)}`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: form({ src: magnet(hash) }),
        }).catch(() => {});
        throw new NotReadyError();
      }
      const files = data.content.map((f) => ({ name: f.path.split('/').pop(), path: f.path, size: f.size, link: f.stream_link || f.link }));
      const file = pickFile(files, { ...ep, strict: true });
      if (!file) throw new NoVideoError();
      return file.link;
    },
    async listLibrary() {
      const data = await fetchJson(`${base}/item/listall?apikey=${encodeURIComponent(key)}`);
      const files = Array.isArray(data?.files) ? data.files : [];
      return files
        .filter((f) => f.link && /\.(mkv|mp4|avi|mov|wmv|m4v|ts|m2ts|webm)$/i.test(f.name || ''))
        .slice(0, 50)
        .map((f) => ({ id: f.id, name: f.name, size: Number(f.size) || 0, url: f.link }));
    },
  };
};

// ---------------- TorBox ----------------
const TB_CACHE_TTL = 5 * 60_000;
const TB_LIST_TTL = 45_000;
const TB_ID_TTL = 30 * 60_000;
const tbCheckCache = new Map(); // `${keyPrefix}:${hash}` -> { cached, files, exp }
const tbListCache = new Map(); // keyPrefix -> { exp, data }
const tbListInFlight = new Map();
const tbTorrentCache = new Map(); // `${keyPrefix}:${hash}` -> { exp, torrent }
const tbUsenetCheckCache = new Map(); // `${keyPrefix}:${md5}` -> { cached, files, hasFilesChecked, exp }
const tbUsenetListCache = new Map(); // keyPrefix -> { exp, data }
const tbUsenetListInFlight = new Map();
const tbUsenetItemCache = new Map(); // `${keyPrefix}:${md5}` -> { exp, item }

// TorBox allows 300 requests/minute per key and 60 new (uncached) torrents/hour.
// We stay under both and back off for a minute after a 429.
const tbLimiter = createLimiter({ capacity: 250, perMs: 60_000 });
const tbAddLimiter = createLimiter({ capacity: 50, perMs: 3600_000 });
const tbBreaker = createBreaker();

async function tbFetch(tag, url, opts, { add = false } = {}) {
  if (tbBreaker.isOpen(tag)) {
    throw new RateLimitError('TorBox asked us to slow down. Try again in a minute.', tbBreaker.retryAfterMs(tag));
  }
  await tbLimiter.acquire(tag, { maxWaitMs: 3000, message: 'TorBox request limit reached for this key. Try again in a minute.' });
  if (add) await tbAddLimiter.acquire(tag, { message: 'TorBox limit for adding new torrents reached (60 per hour). Pick a cached ⚡ stream for now.' });
  try {
    return await fetchJson(url, opts);
  } catch (err) {
    if (err.status === 429) tbBreaker.open(tag, 60_000);
    throw err;
  }
}

export const _torboxLimits = { tbLimiter, tbAddLimiter, tbBreaker };

const setBounded = (map, k, v, max) => {
  if (map.size >= max) map.delete(map.keys().next().value);
  map.set(k, v);
};

async function tbGetMyList(base, headers, tag, force = false) {
  if (!force) {
    const hit = tbListCache.get(tag);
    if (hit && hit.exp > Date.now()) return hit.data;
  }
  if (tbListInFlight.has(tag)) return tbListInFlight.get(tag);
  const p = tbFetch(tag, `${base}/torrents/mylist?bypass_cache=${force ? 'true' : 'false'}`, { headers, timeout: 6000 })
    .then((res) => {
      const rows = Array.isArray(res?.data) ? res.data : [];
      setBounded(tbListCache, tag, { exp: Date.now() + TB_LIST_TTL, data: rows }, 50);
      for (const x of rows) {
        if (x?.hash && x?.download_finished && x?.files?.length) {
          setBounded(tbTorrentCache, `${tag}:${String(x.hash).toLowerCase()}`, { exp: Date.now() + TB_ID_TTL, torrent: x }, 5000);
        }
      }
      return rows;
    })
    .finally(() => tbListInFlight.delete(tag));
  tbListInFlight.set(tag, p);
  return p;
}

const isIp = (ip) => /^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip) || (ip.includes(':') && /^[0-9a-f:]+$/i.test(ip));

const torbox = (key) => {
  const base = 'https://api.torbox.app/v1/api';
  const headers = { authorization: `Bearer ${key}` };
  const tag = accountTag('torbox', key);
  return {
    async checkCached(hashes, filesMap = null) {
      const out = new Map();
      const wantFiles = filesMap instanceof Map;
      const now = Date.now();
      const missing = [];
      for (const h of hashes) {
        const ck = `${tag}:${h}`;
        const hit = tbCheckCache.get(ck);
        if (hit && hit.exp > now && (!wantFiles || hit.hasFilesChecked)) {
          out.set(h, hit.cached);
          if (wantFiles && hit.files) filesMap.set(h, hit.files);
        } else {
          out.set(h, false);
          missing.push(h);
        }
      }
      const chunks = [];
      for (let i = 0; i < missing.length; i += 100) chunks.push(missing.slice(i, i + 100));
      await Promise.all(
        chunks.map(async (chunk) => {
          try {
            const data = await tbFetch(
              tag,
              `${base}/torrents/checkcached?hash=${chunk.join(',')}&format=list&list_files=${wantFiles ? 'true' : 'false'}`,
              { headers, timeout: 4500 },
            );
            const found = new Set();
            for (const item of data?.data || []) {
              const h = String(item.hash).toLowerCase();
              found.add(h);
              out.set(h, true);
              const files =
                wantFiles && Array.isArray(item.files) && item.files.length
                  ? item.files.map((f) => ({
                      id: f.id,
                      name: f.short_name || String(f.name || '').split('/').pop(),
                      path: f.name,
                      size: Number(f.size) || 0,
                    }))
                  : null;
              if (wantFiles && files) filesMap.set(h, files);
              setBounded(tbCheckCache, `${tag}:${h}`, { cached: true, files, hasFilesChecked: wantFiles, exp: Date.now() + TB_CACHE_TTL }, 10000);
            }
            for (const h of chunk) {
              if (!found.has(h)) {
                setBounded(tbCheckCache, `${tag}:${h}`, { cached: false, files: null, hasFilesChecked: wantFiles, exp: Date.now() + TB_CACHE_TTL }, 10000);
              }
            }
          } catch {
            chunk.forEach((h) => out.set(h, null));
          }
        }),
      );
      return out;
    },
    async resolve(hash, ep = {}) {
      const ck = `${tag}:${hash}`;
      let t = null;
      const cachedT = tbTorrentCache.get(ck);
      if (cachedT && cachedT.exp > Date.now()) {
        t = cachedT.torrent;
      } else {
        const listStart = Date.now();
        try {
          const rows = await tbGetMyList(base, headers, tag, false);
          t = rows.find((x) => String(x.hash).toLowerCase() === hash) || null;
        } finally {
          observe('resolve.stage.torbox_mylist', Date.now() - listStart);
        }
      }
      const state = tbCheckCache.get(ck);
      const cachedOnly = !!ep.disableUncached || (state?.cached === true && state.exp > Date.now());
      const ready = item => item?.download_finished && item.files?.length;
      let id = t?.id;
      if (!t) {
        const fd = new FormData();
        fd.append('magnet', magnet(hash));
        fd.append('add_only_if_cached', String(cachedOnly));
        const prepStart = Date.now();
        let created;
        try {
          created = await tbFetch(tag, base + '/torrents/createtorrent', {
            method: 'POST', headers, body: fd, timeout: 6000,
          }, { add: !cachedOnly });
        } finally {
          observe('resolve.stage.torbox_prepare', Date.now() - prepStart);
        }
        id = created?.data?.torrent_id;
        if (!id) throw new Error('TorBox could not prepare this file');
      }
      // The list can lag behind a cached add. Ask for the exact item, including
      // its files, and retry only the read. Never queue another torrent on retry.
      if (!ready(t) && id) {
        const pollStart = Date.now();
        let pollWaitMs = 0;
        try {
          for (const delay of (cachedOnly ? [0,250,650,1100] : [0])) {
            if (delay) {
              pollWaitMs += delay;
              await sleep(delay);
            }
            inc('resolve.poll_attempts');
            try {
              const item = (await tbFetch(tag, base + '/torrents/myitem?id=' + encodeURIComponent(id) +
                '&bypass_cache=true&files=true', { headers, timeout: 3500 }))?.data;
              if (item && (String(item.id)!==String(id) || (item.hash && String(item.hash).toLowerCase()!==hash))) {
                throw new NoVideoError('TorBox item identity mismatch');
              }
              t = item;
              if (ready(t)) break;
            } catch (err) {
              if (err.status !== 404) throw err;
            }
          }
        } finally {
          observe('resolve.stage.torbox_poll', Date.now() - pollStart);
          observe('resolve.stage.torbox_poll_wait', pollWaitMs);
        }
        tbListCache.delete(tag);
        if (ready(t)) setBounded(tbTorrentCache, ck, { exp: Date.now()+TB_ID_TTL, torrent:t }, 5000);
      }
      if (!ready(t)) {
        tbCheckCache.delete(ck);
        throw new NotReadyError(cachedOnly ? 'TorBox has not finished preparing the cached file. Retry shortly.' : undefined);
      }
      const files = t.files.map((f) => ({ id: f.id, name: f.short_name || f.name, path: f.name, size: f.size }));
      const file = pickFile(files, { ...ep, strict: true });
      if (!file) throw new NoVideoError();
      const ipParam = ep.clientIp && isIp(ep.clientIp) ? `&user_ip=${encodeURIComponent(ep.clientIp)}` : '';
      const dlUrl = `${base}/torrents/requestdl?token=${encodeURIComponent(key)}&torrent_id=${t.id}&file_id=${file.id}${ipParam}`;
      const dlStart = Date.now();
      let dl;
      try {
        try {
          dl = await tbFetch(tag, dlUrl, { headers, timeout: 6000 });
        } catch (err) {
          // One retry for a timeout or a TorBox 5xx; anything else is a real answer.
          const transient = err.name === 'AbortError' || (err.status >= 500 && err.status < 600);
          if (!transient) throw err;
          await sleep(400);
          dl = await tbFetch(tag, dlUrl, { headers, timeout: 8000 });
        }
      } finally {
        observe('resolve.stage.torbox_requestdl', Date.now() - dlStart);
      }
      if (!dl?.data) throw new Error(dl?.detail || 'TorBox download link unavailable');
      if (ep.verifyTracks && ep.disableUncached && ep.matchContent) {
        const trackUrl = dl.data;
        queueMicrotask(() => { void inspectTracks(tag, hash, file.id, trackUrl).catch(() => {}); });
      }
      return dl.data;
    },
    async listLibrary() {
      const rows = await tbGetMyList(base, headers, tag, false);
      return rows
        .filter((t) => t?.download_finished && t.files?.length && t.hash)
        .slice(0, 50)
        .map((t) => ({ hash: String(t.hash).toLowerCase(), name: t.name || t.hash, size: Number(t.size) || 0 }));
    },
    async checkUsenetCached(hashes, filesMap = null, altHashesMap = null) {
      const out = new Map();
      const wantFiles = filesMap instanceof Map;
      const now = Date.now();
      const isMd5 = (x) => /^[a-f0-9]{32}$/.test(x);
      const clean = [...new Set((hashes || []).map((h) => String(h || '').toLowerCase()).filter(isMd5))];
      const pending = new Map(); // primary -> deduped candidate hashes
      const querySet = new Set();
      for (const h of clean) {
        const hit = tbUsenetCheckCache.get(`${tag}:${h}`);
        if (hit && hit.exp > now && (!wantFiles || hit.hasFilesChecked)) {
          out.set(h, hit.cached);
          if (wantFiles && hit.files) filesMap.set(h, hit.files);
          continue;
        }
        const alts = altHashesMap instanceof Map
          ? (altHashesMap.get(h) || []).map((x) => String(x || '').toLowerCase()).filter(isMd5)
          : [];
        const candidates = [...new Set([h, ...alts])];
        pending.set(h, candidates);
        for (const c of candidates) {
          const ch = tbUsenetCheckCache.get(`${tag}:${c}`);
          if (!(ch && ch.exp > now && (!wantFiles || ch.hasFilesChecked))) {
            querySet.add(c);
          }
        }
      }
      const queryHashes = [...querySet];
      const chunks = [];
      for (let i = 0; i < queryHashes.length; i += 100) chunks.push(queryHashes.slice(i, i + 100));
      const candidateResults = new Map(); // hash -> { cached: boolean|null, files }
      await Promise.all(
        chunks.map(async (chunk) => {
          try {
            const data = await tbFetch(
              tag,
              `${base}/usenet/checkcached?format=list&list_files=${wantFiles ? 'true' : 'false'}`,
              {
                method: 'POST',
                headers: { ...headers, 'content-type': 'application/json' },
                body: JSON.stringify({ hashes: chunk }),
                timeout: 5000,
              },
            );
            if (data?.success === false) {
              chunk.forEach((h) => candidateResults.set(h, { cached: null, files: null }));
              return;
            }
            const found = new Set();
            for (const item of data?.data || []) {
              const h = String(item.hash || '').toLowerCase();
              if (!isMd5(h)) continue;
              found.add(h);
              const files =
                wantFiles && Array.isArray(item.files) && item.files.length
                  ? item.files.map((f) => ({
                      id: f.id,
                      name: f.short_name || String(f.name || '').split('/').pop(),
                      path: f.name,
                      size: Number(f.size) || 0,
                    }))
                  : null;
              candidateResults.set(h, { cached: true, files });
              setBounded(tbUsenetCheckCache, `${tag}:${h}`, { cached: true, files, hasFilesChecked: wantFiles, exp: Date.now() + TB_CACHE_TTL }, 10000);
            }
            for (const h of chunk) {
              if (!found.has(h)) {
                candidateResults.set(h, { cached: false, files: null });
                setBounded(tbUsenetCheckCache, `${tag}:${h}`, { cached: false, files: null, hasFilesChecked: wantFiles, exp: Date.now() + TB_CACHE_TTL }, 10000);
              }
            }
          } catch {
            // Non-Pro accounts or transient errors gracefully leave cache state unknown.
            chunk.forEach((h) => candidateResults.set(h, { cached: null, files: null }));
          }
        }),
      );
      const getCandidate = (c) => {
        if (candidateResults.has(c)) return candidateResults.get(c);
        const hit = tbUsenetCheckCache.get(`${tag}:${c}`);
        if (hit && hit.exp > now && (!wantFiles || hit.hasFilesChecked)) return hit;
        return { cached: null, files: null };
      };
      for (const [primary, candidates] of pending) {
        let hitFiles = null;
        let anyCached = false;
        let anyFalse = false;
        for (const c of candidates) {
          const res = getCandidate(c);
          if (res?.cached === true) {
            anyCached = true;
            if (wantFiles && !hitFiles && res.files?.length) hitFiles = res.files;
          } else if (res?.cached === false) {
            anyFalse = true;
          }
        }
        if (anyCached) {
          out.set(primary, true);
          if (wantFiles && hitFiles) filesMap.set(primary, hitFiles);
          setBounded(tbUsenetCheckCache, `${tag}:${primary}`, { cached: true, files: hitFiles, hasFilesChecked: wantFiles, exp: Date.now() + TB_CACHE_TTL }, 10000);
        } else if (!anyFalse) {
          out.set(primary, null);
        } else {
          out.set(primary, false);
          setBounded(tbUsenetCheckCache, `${tag}:${primary}`, { cached: false, files: null, hasFilesChecked: wantFiles, exp: Date.now() + TB_CACHE_TTL }, 10000);
        }
      }
      return out;
    },
    async resolveUsenet(nzbHash, nzbUrl, ep = {}) {
      const h = String(nzbHash || '').toLowerCase();
      const ck = `${tag}:${h}`;
      const altHashes = usenetAltHashes(nzbUrl, ep.title, h);
      const titleLower = String(ep.title || '').trim().toLowerCase();
      const ready = (item) => item?.download_finished && item.files?.length;
      let item = null;
      const cachedItem = tbUsenetItemCache.get(ck);
      if (cachedItem && cachedItem.exp > Date.now()) {
        item = cachedItem.item;
      } else {
        const listStart = Date.now();
        let rows;
        try {
          const listHit = tbUsenetListCache.get(tag);
          if (listHit && listHit.exp > Date.now()) {
            rows = listHit.data;
          } else if (tbUsenetListInFlight.has(tag)) {
            rows = await tbUsenetListInFlight.get(tag);
          } else {
            const p = tbFetch(tag, `${base}/usenet/mylist?bypass_cache=false`, { headers, timeout: 6000 })
              .then((res) => {
                const list = Array.isArray(res?.data) ? res.data : [];
                setBounded(tbUsenetListCache, tag, { exp: Date.now() + TB_LIST_TTL, data: list }, 50);
                for (const x of list) {
                  if (x?.hash && ready(x)) {
                    setBounded(tbUsenetItemCache, `${tag}:${String(x.hash).toLowerCase()}`, { exp: Date.now() + TB_ID_TTL, item: x }, 5000);
                  }
                }
                return list;
              })
              .finally(() => tbUsenetListInFlight.delete(tag));
            tbUsenetListInFlight.set(tag, p);
            rows = await p;
          }
        } finally {
          observe('resolve.stage.torbox_mylist', Date.now() - listStart);
        }
        item = rows.find((x) => {
          const xh = String(x.hash || '').toLowerCase();
          return xh === h || altHashes.includes(xh) || (titleLower && String(x.name || '').trim().toLowerCase() === titleLower);
        }) || null;
      }
      const state = tbUsenetCheckCache.get(ck);
      const cachedOnly = Boolean(ep.cachedOnly) || (state?.cached === true && state.exp > Date.now());
      let id = item?.id;
      if (!item) {
        if (!nzbUrl) {
          const nf = new Error('Usenet link expired — refresh streams in Stremio');
          nf.status = 404;
          throw nf;
        }
        const fd = new FormData();
        fd.append('link', nzbUrl);
        if (ep.title) fd.append('name', String(ep.title).slice(0, 200));
        fd.append('post_processing', '-1');
        fd.append('add_only_if_cached', String(cachedOnly));
        fd.append('details', 'true');
        const prepStart = Date.now();
        let created;
        try {
          try {
            created = await tbFetch(tag, `${base}/usenet/createusenetdownload`, {
              method: 'POST', headers, body: fd, timeout: 8000,
            }, { add: !cachedOnly });
          } catch (err) {
            const code = String(err?.data?.error || '');
            const detail = String(err?.data?.detail || '');
            if (code === 'PLAN_RESTRICTED_FEATURE' || /pro\b|usenet.*plan|plan.*usenet/i.test(detail)) {
              const pe = new Error('TorBox Pro plan required for Usenet streams');
              pe.status = 403;
              throw pe;
            }
            if (code === 'DOWNLOAD_NOT_CACHED' || (err?.status === 404 && /not found in cache|not_cached/i.test(`${detail} ${code}`))) {
              tbUsenetCheckCache.delete(ck);
              throw new NotReadyError('TorBox Usenet cache expired for this link. Refresh streams or pick another link.');
            }
            throw err;
          }
        } finally {
          observe('resolve.stage.torbox_prepare', Date.now() - prepStart);
        }
        if (created?.success === false) {
          const code = String(created?.error || '');
          const detail = String(created?.detail || '');
          if (code === 'PLAN_RESTRICTED_FEATURE' || /pro\b|usenet.*plan|plan.*usenet/i.test(detail)) {
            const pe = new Error('TorBox Pro plan required for Usenet streams');
            pe.status = 403;
            throw pe;
          }
          if (code === 'DOWNLOAD_NOT_CACHED' || /not found in cache|not_cached/i.test(`${detail} ${code}`)) {
            tbUsenetCheckCache.delete(ck);
            throw new NotReadyError('TorBox Usenet cache expired for this link. Refresh streams or pick another link.');
          }
          throw new Error(detail || 'TorBox could not add this NZB');
        }
        if (ready(created?.data?.details)) {
          item = created.data.details;
          tbUsenetListCache.delete(tag);
          setBounded(tbUsenetItemCache, ck, { exp: Date.now() + TB_ID_TTL, item }, 5000);
        }
        id = item?.id ?? created?.data?.usenetdownload_id ?? created?.data?.usenet_id ?? created?.data?.id;
        if (!id) throw new Error('TorBox could not prepare this Usenet file');
      }
      if (!ready(item) && id) {
        const pollStart = Date.now();
        let pollWaitMs = 0;
        try {
          for (const delay of [0, 350, 850, 1500]) {
            if (delay) {
              pollWaitMs += delay;
              await sleep(delay);
            }
            inc('resolve.poll_attempts');
            try {
              const next = (await tbFetch(tag, `${base}/usenet/myitem?id=${encodeURIComponent(id)}&bypass_cache=true&files=true`, { headers, timeout: 3500 }))?.data;
              if (next) {
                item = next;
                if (ready(item)) break;
              }
            } catch (err) {
              if (err.status === 404) {
                try {
                  const fallback = await tbFetch(tag, `${base}/usenet/mylist?id=${encodeURIComponent(id)}&bypass_cache=true`, { headers, timeout: 3500 });
                  const found = Array.isArray(fallback?.data) ? fallback.data.find((x) => String(x?.id) === String(id)) : fallback?.data;
                  if (found) {
                    item = found;
                    if (ready(item)) break;
                  }
                } catch (fbErr) {
                  if (fbErr.status !== 404) throw fbErr;
                }
              } else {
                throw err;
              }
            }
          }
        } finally {
          observe('resolve.stage.torbox_poll', Date.now() - pollStart);
          observe('resolve.stage.torbox_poll_wait', pollWaitMs);
        }
        tbUsenetListCache.delete(tag);
        if (ready(item)) setBounded(tbUsenetItemCache, ck, { exp: Date.now() + TB_ID_TTL, item }, 5000);
      }
      if (!ready(item)) {
        tbUsenetCheckCache.delete(ck);
        throw new NotReadyError('Usenet NZB is downloading on TorBox. Try again shortly.');
      }
      const files = item.files.map((f) => ({ id: f.id, name: f.short_name || f.name, path: f.name, size: f.size }));
      const file = pickFile(files, { ...ep, strict: true });
      if (!file) throw new NoVideoError();
      const ipParam = ep.clientIp && isIp(ep.clientIp) ? `&user_ip=${encodeURIComponent(ep.clientIp)}` : '';
      const dlUrl = `${base}/usenet/requestdl?token=${encodeURIComponent(key)}&usenet_id=${item.id}&file_id=${file.id}${ipParam}`;
      const dlStart = Date.now();
      let dl;
      try {
        try {
          dl = await tbFetch(tag, dlUrl, { headers, timeout: 6000 });
        } catch (err) {
          const transient = err.name === 'AbortError' || (err.status >= 500 && err.status < 600);
          if (!transient) throw err;
          await sleep(400);
          dl = await tbFetch(tag, dlUrl, { headers, timeout: 8000 });
        }
      } finally {
        observe('resolve.stage.torbox_requestdl', Date.now() - dlStart);
      }
      if (!dl?.data) throw new Error(dl?.detail || 'TorBox Usenet download link unavailable');
      if (ep.verifyTracks && ep.disableUncached && cachedOnly) {
        const trackUrl = dl.data;
        queueMicrotask(() => { void inspectTracks(tag, h, file.id, trackUrl).catch(() => {}); });
      }
      return dl.data;
    },
  };
};

// ---------------- Debrid-Link ----------------
const debridlink = (key) => {
  const base = 'https://debrid-link.com/api/v2';
  const headers = { authorization: `Bearer ${key}` };
  return {
    async checkCached(hashes) {
      return new Map(hashes.map((h) => [h, null]));
    },
    async resolve(hash, ep) {
      const data = await fetchJson(`${base}/seedbox/add`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ url: magnet(hash), async: true }),
      });
      const v = data?.value;
      const files = (v?.files || []).map((f) => ({ name: f.name, path: f.name, size: f.size, link: f.downloadUrl, pct: f.downloadPercent }));
      const file = pickFile(files, { ...ep, strict: true });
      if (!file) throw new NoVideoError();
      if (!file.link || (file.pct ?? 100) < 100) throw new NotReadyError();
      return file.link;
    },
  };
};

// ---------------- EasyDebrid ----------------
const easydebrid = (key) => {
  const base = 'https://easydebrid.com/api/v1';
  const headers = { authorization: `Bearer ${key}`, 'content-type': 'application/json' };
  return {
    async checkCached(hashes) {
      const out = new Map(hashes.map((h) => [h, null]));
      if (!hashes.length) return out;
      try {
        const data = await fetchJson(`${base}/link/lookup`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ urls: hashes.map(magnet) }),
          timeout: 5000,
        });
        if (Array.isArray(data?.cached)) {
          hashes.forEach((h, i) => out.set(h, Boolean(data.cached[i])));
        }
      } catch {
        // Leave unknown on lookup failure.
      }
      return out;
    },
    async resolve(hash, ep) {
      const data = await fetchJson(`${base}/link/generate`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ url: magnet(hash) }),
        timeout: 12000,
      });
      const files = Array.isArray(data?.files)
        ? data.files.map((f) => ({
            name: f.filename || f.name || '',
            path: f.directory ? `${f.directory}/${f.filename || f.name || ''}` : (f.filename || f.name || ''),
            size: Number(f.size) || 0,
            url: f.url,
          }))
        : [];
      if (!files.length) throw new NotReadyError();
      const file = pickFile(files, { ...ep, strict: true });
      if (!file?.url) throw new NoVideoError();
      return file.url;
    },
  };
};

// ---------------- Offcloud ----------------
const offcloud = (key) => {
  const base = 'https://offcloud.com/api';
  return {
    async checkCached(hashes) {
      const out = new Map(hashes.map((h) => [h, null]));
      if (!hashes.length) return out;
      try {
        const data = await fetchJson(`${base}/cache?key=${encodeURIComponent(key)}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ hashes }),
          timeout: 5000,
        });
        if (Array.isArray(data?.cachedItems)) {
          const cached = new Set(data.cachedItems.map((h) => String(h).toLowerCase()));
          hashes.forEach((h) => out.set(h, cached.has(h.toLowerCase())));
        }
      } catch {
        // Leave unknown on failure.
      }
      return out;
    },
    async resolve(hash, ep) {
      const data = await fetchJson(`${base}/cloud?key=${encodeURIComponent(key)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: magnet(hash) }),
        timeout: 12000,
      });
      if (data?.status === 'error' || !data?.requestId) {
        throw new Error(data?.error || 'Offcloud error');
      }
      if (data.isDirectory) {
        const list = await fetchJson(`${base}/cloud/explore/${encodeURIComponent(data.requestId)}?key=${encodeURIComponent(key)}`, { timeout: 8000 });
        const urls = Array.isArray(list) ? list : [];
        const files = urls.map((u) => {
          const name = decodeURIComponent(String(u).split('/').pop() || '');
          return { name, path: name, size: 0, url: u };
        });
        const file = pickFile(files, { ...ep, strict: true });
        if (!file?.url) throw new NoVideoError();
        return file.url;
      }
      if (!data.url) throw new NotReadyError();
      return data.url;
    },
  };
};

// ---------------- Direct P2P (No Debrid) ----------------
const p2p = () => ({
  async checkCached(hashes) {
    return new Map(hashes.map((h) => [h, null]));
  },
  async resolve() {
    throw new NotReadyError('Direct P2P streams play natively in Stremio.');
  },
});

// ---------------- StremThru Shared Cache Check ----------------
const STREMTHRU_STORE = {
  realdebrid: 'realdebrid',
  alldebrid: 'alldebrid',
  debridlink: 'debridlink',
  easydebrid: 'easydebrid',
  offcloud: 'offcloud',
  premiumize: 'premiumize',
  torbox: 'torbox',
};

export async function checkStremThruCache(providerName, hashes) {
  const out = new Map();
  const store = STREMTHRU_STORE[providerName];
  if (!store || !hashes?.length) return out;
  const list = [...new Set(hashes.map((h) => h.toLowerCase()))].slice(0, 150);
  const chunks = [];
  for (let i = 0; i < list.length; i += 50) chunks.push(list.slice(i, i + 50));
  const stremThruBase = (process.env.STREMTHRU_URL || 'https://stremthru.13377001.xyz').replace(/\/+$/, '');
  const headers = { 'X-StremThru-Store-Name': store };
  // Never forward user debrid keys to a third-party host; only send operator auth to a self-hosted instance.
  if (process.env.STREMTHRU_URL && process.env.STREMTHRU_AUTH) {
    headers['X-StremThru-Store-Authorization'] = `Bearer ${process.env.STREMTHRU_AUTH}`;
  }
  await Promise.all(chunks.map(async (chunk) => {
    const url = `${stremThruBase}/v0/store/magnets/check?magnet=${chunk.join(',')}`;
    try {
      const data = await fetchJson(url, { headers, timeout: 3500 });
      const items = data?.data?.items || data?.items || [];
      for (const item of items) {
        const h = String(item.hash || '').toLowerCase();
        if (/^[a-f0-9]{40}$/.test(h) && item.status === 'cached') out.set(h, true);
      }
    } catch {
      // Public cache check is best-effort; never fail stream responses.
    }
  }));
  return out;
}

const FACTORIES = { realdebrid, alldebrid, premiumize, torbox, debridlink, easydebrid, offcloud, p2p };

export function getProvider(name, key) {
  const f = FACTORIES[name];
  if (!f) throw new Error(`Unsupported provider: ${name}`);
  return f(key);
}

export const PROVIDER_SHORT = {
  realdebrid: 'RD',
  alldebrid: 'AD',
  premiumize: 'PM',
  torbox: 'TB',
  debridlink: 'DL',
  easydebrid: 'ED',
  offcloud: 'OC',
  p2p: 'P2P',
};
