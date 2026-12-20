// Debrid providers. Each provider implements:
//   checkCached(hashes) -> Map<hash, boolean|null>   (null = provider can't tell)
//   resolve(infoHash, { season, episode }) -> direct HTTPS URL (throws if not ready)

import { fetchJson } from './http.js';
import { pickFile } from './parse.js';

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
  constructor(msg = 'No playable video file found in torrent.') {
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
        const file = pickFile(files, ep);
        if (!file) throw new NoVideoError();
        await post(`/torrents/selectFiles/${id}`, { files: String(file.id) });
        await sleep(1500);
        info = await get(`/torrents/info/${id}`);
      }
      if (info.status !== 'downloaded' || !info.links?.length) throw new NotReadyError();
      const selected = info.files.filter((f) => f.selected === 1);
      const files = selected.map((f, i) => ({ idx: i, name: f.path.split('/').pop(), path: f.path, size: f.bytes }));
      const file = pickFile(files, ep);
      if (!file) throw new NoVideoError();
      const link = info.links[file.idx] || info.links[0];
      const un = await post('/unrestrict/link', { link });
      return un.download;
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
      const file = pickFile(files, ep);
      if (!file) throw new NoVideoError();
      if (!file.link) throw new NotReadyError();
      const un = await call('/v4/link/unlock', { link: file.link });
      return un.link;
    },
  };
};

// ---------------- Premiumize ----------------
const premiumize = (key) => {
  const base = 'https://www.premiumize.me/api';
  return {
    async checkCached(hashes) {
      const out = new Map();
      const chunks = [];
      for (let i = 0; i < hashes.length; i += 100) chunks.push(hashes.slice(i, i + 100));
      await Promise.all(
        chunks.map(async (chunk) => {
          const q = chunk.map((h) => `items[]=${h}`).join('&');
          try {
            const data = await fetchJson(`${base}/cache/check?apikey=${encodeURIComponent(key)}&${q}`);
            chunk.forEach((h, j) => out.set(h, Boolean(data?.response?.[j])));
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
      const file = pickFile(files, ep);
      if (!file) throw new NoVideoError();
      return file.link;
    },
  };
};

// ---------------- TorBox ----------------
const torbox = (key) => {
  const base = 'https://api.torbox.app/v1/api';
  const headers = { authorization: `Bearer ${key}` };
  return {
    async checkCached(hashes, filesMap = null) {
      const out = new Map(hashes.map((h) => [h, false]));
      const chunks = [];
      for (let i = 0; i < hashes.length; i += 100) chunks.push(hashes.slice(i, i + 100));
      const wantFiles = filesMap instanceof Map;
      await Promise.all(
        chunks.map(async (chunk) => {
          try {
            const data = await fetchJson(
              `${base}/torrents/checkcached?hash=${chunk.join(',')}&format=list&list_files=${wantFiles ? 'true' : 'false'}`,
              { headers, timeout: 6000 },
            );
            for (const item of data?.data || []) {
              const h = String(item.hash).toLowerCase();
              out.set(h, true);
              if (wantFiles && Array.isArray(item.files) && item.files.length) {
                filesMap.set(
                  h,
                  item.files.map((f) => ({
                    id: f.id,
                    name: f.short_name || String(f.name || '').split('/').pop(),
                    path: f.name,
                    size: Number(f.size) || 0,
                  })),
                );
              }
            }
          } catch {
            chunk.forEach((h) => out.set(h, null));
          }
        }),
      );
      return out;
    },
    async resolve(hash, ep) {
      const list = await fetchJson(`${base}/torrents/mylist?bypass_cache=true`, { headers });
      let t = (list?.data || []).find((x) => String(x.hash).toLowerCase() === hash);
      if (!t) {
        const fd = new FormData();
        fd.append('magnet', magnet(hash));
        fd.append('add_only_if_cached', 'false');
        const created = await fetchJson(`${base}/torrents/createtorrent`, { method: 'POST', headers, body: fd });
        const id = created?.data?.torrent_id;
        if (!id) throw new Error(created?.detail || 'TorBox create failed');
        await sleep(1500);
        t = (await fetchJson(`${base}/torrents/mylist?id=${id}&bypass_cache=true`, { headers }))?.data;
      }
      if (!t?.download_finished || !t.files?.length) throw new NotReadyError();
      const files = t.files.map((f) => ({ id: f.id, name: f.short_name || f.name, path: f.name, size: f.size }));
      const file = pickFile(files, ep);
      if (!file) throw new NoVideoError();
      const dl = await fetchJson(
        `${base}/torrents/requestdl?token=${encodeURIComponent(key)}&torrent_id=${t.id}&file_id=${file.id}`,
        { headers },
      );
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
      const file = pickFile(files, ep);
      if (!file) throw new NoVideoError();
      if (!file.link || (file.pct ?? 100) < 100) throw new NotReadyError();
      return file.link;
    },
  };
};

const FACTORIES = { realdebrid, alldebrid, premiumize, torbox, debridlink };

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
};
