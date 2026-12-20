// Torrent sources. Every scraper returns:
//   { infoHash, title, size, seeders, source }
// All sources are public JSON APIs keyed by IMDb ID or title.

import { fetchJson, memo } from './http.js';
import { matchesEpisode } from './parse.js';

const HOUR = 3600_000;

export const getMeta = memo(12 * HOUR, async (type, imdbId) => {
  try {
    const data = await fetchJson(`https://v3-cinemeta.strem.io/meta/${type}/${imdbId}.json`, { timeout: 6000 });
    return data?.meta || null;
  } catch {
    return null;
  }
});

const YTS_HOSTS = (process.env.YTS_HOSTS || 'https://movies-api.accel.li,https://yts.lt,https://yts.mx')
  .split(',')
  .map((h) => h.trim())
  .filter(Boolean);

async function yts(imdbId) {
  let data = null;
  let lastErr;
  for (const host of YTS_HOSTS) {
    try {
      data = await fetchJson(`${host}/api/v2/list_movies.json?query_term=${imdbId}`, { ttl: HOUR, timeout: 6000 });
      if (data?.status === 'ok') break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (!data && lastErr) throw lastErr;
  const movies = data?.data?.movies || [];
  return movies.flatMap((m) =>
    (m.torrents || []).map((t) => ({
      infoHash: t.hash.toLowerCase(),
      title: `${m.title_long || m.title} ${t.quality} ${t.type === 'bluray' ? 'BluRay' : t.type === 'web' ? 'WEB' : t.type} ${t.video_codec || ''} YTS`.trim(),
      size: t.size_bytes || 0,
      seeders: t.seeds || 0,
      source: 'YTS',
    })),
  );
}

async function eztv(imdbId, season, episode) {
  const id = imdbId.replace(/^tt/, '');
  const out = [];
  for (let page = 1; page <= 3; page++) {
    const data = await fetchJson(`https://eztvx.to/api/get-torrents?imdb_id=${id}&limit=100&page=${page}`, { ttl: HOUR });
    const list = data?.torrents || [];
    for (const t of list) {
      if (Number(t.season) === Number(season) && Number(t.episode) === Number(episode)) {
        out.push({
          infoHash: String(t.hash).toLowerCase(),
          title: t.filename || t.title,
          size: Number(t.size_bytes) || 0,
          seeders: t.seeds || 0,
          source: 'EZTV',
        });
      }
    }
    if (list.length < 100) break;
  }
  return out;
}

async function apibay(query) {
  const data = await fetchJson(`https://apibay.org/q.php?q=${encodeURIComponent(query)}&cat=200`, { ttl: HOUR, timeout: 3500 });
  if (!Array.isArray(data)) return [];
  return data
    .filter((t) => t.info_hash && t.info_hash !== '0000000000000000000000000000000000000000')
    .map((t) => ({
      infoHash: t.info_hash.toLowerCase(),
      title: t.name,
      size: Number(t.size) || 0,
      seeders: Number(t.seeders) || 0,
      source: 'TPB',
    }));
}

const knaben = memo(15 * 60_000, async (query) => {
  const data = await fetchJson('https://api.knaben.org/v1', {
    method: 'POST',
    ttl: 0,
    timeout: 3500,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ search_type: '100%', search_field: 'title', query, order_by: 'seeders', order_direction: 'desc', size: 100, hide_unsafe: true, hide_xxx: true }),
  });
  return (data?.hits || [])
    .filter((t) => t.hash)
    .map((t) => ({
      infoHash: t.hash.toLowerCase(),
      title: t.title,
      size: Number(t.bytes) || 0,
      seeders: Number(t.seeders) || 0,
      source: 'Knaben',
    }));
});

function parseSizeText(str) {
  const m = String(str || '').match(/([\d.]+)\s*(TB|GB|MB|KB)/i);
  if (!m) return 0;
  const n = parseFloat(m[1]);
  const unit = m[2].toUpperCase();
  const mult = unit === 'TB' ? 1024 ** 4 : unit === 'GB' ? 1024 ** 3 : unit === 'MB' ? 1024 ** 2 : 1024;
  return Math.round(n * mult);
}

async function torrentio(type, id) {
  const data = await fetchJson(`https://torrentio.strem.fun/stream/${type}/${encodeURIComponent(id)}.json`, {
    ttl: HOUR,
    timeout: 3500,
    headers: { 'user-agent': 'Mozilla/5.0' },
  });
  return (data?.streams || [])
    .filter((s) => s.infoHash)
    .map((s) => {
      const lines = String(s.title || '').split('\n');
      const metaLine = lines.find((l) => l.includes('💾') || l.includes('👤')) || '';
      const seedMatch = metaLine.match(/👤\s*(\d+)/);
      const sizeMatch = metaLine.match(/💾\s*([\d.]+\s*(?:TB|GB|MB|KB))/i);
      return {
        infoHash: String(s.infoHash).toLowerCase(),
        title: s.behaviorHints?.filename || lines[0] || '',
        size: sizeMatch ? parseSizeText(sizeMatch[1]) : 0,
        seeders: seedMatch ? Number(seedMatch[1]) : 0,
        source: 'Torrentio',
      };
    });
}

let solidCooldownUntil = 0;

async function solidtorrents(query) {
  if (Date.now() < solidCooldownUntil) return [];
  try {
    const data = await fetchJson(`https://solidtorrents.to/api/v1/search?q=${encodeURIComponent(query)}&category=Video&limit=50`, {
      ttl: HOUR,
      timeout: 3500,
      headers: { 'user-agent': 'Mozilla/5.0' },
    });
    return (data?.results || [])
      .filter((t) => t.infohash)
      .map((t) => ({
        infoHash: String(t.infohash).toLowerCase(),
        title: t.title || '',
        size: Number(t.size) || 0,
        seeders: Number(t.swarm?.seeders ?? t.seeders) || 0,
        source: 'SolidTorrents',
      }));
  } catch (err) {
    if (err.status === 429) solidCooldownUntil = Date.now() + 60_000;
    throw err;
  }
}

async function zilean(imdbId, season, episode) {
  const qs = new URLSearchParams({ ImdbId: imdbId });
  if (season != null) qs.set('Season', String(season));
  if (episode != null) qs.set('Episode', String(episode));
  const data = await fetchJson(`https://zileanfortheweebs.midnightignite.me/dmm/filtered?${qs}`, {
    ttl: HOUR,
    timeout: 3500,
    headers: { 'user-agent': 'Mozilla/5.0' },
  });
  if (!Array.isArray(data)) return [];
  return data
    .filter((t) => t.info_hash && !t.trash)
    .map((t) => ({
      infoHash: String(t.info_hash).toLowerCase(),
      title: t.raw_title || t.parsed_title || '',
      size: Number(t.size) || 0,
      seeders: 1,
      source: 'Zilean',
    }));
}

async function torrentscsv(query) {
  const data = await fetchJson(`https://torrents-csv.com/service/search?q=${encodeURIComponent(query)}&size=50`, {
    ttl: HOUR,
    timeout: 3500,
    headers: { 'user-agent': 'Mozilla/5.0' },
  });
  return (data?.torrents || [])
    .filter((t) => t.infohash)
    .map((t) => ({
      infoHash: String(t.infohash).toLowerCase(),
      title: t.name || '',
      size: Number(t.size_bytes) || 0,
      seeders: Number(t.seeders) || 0,
      source: 'TorrentsCSV',
    }));
}

function titleVariants(name) {
  const out = new Set();
  const base = String(name || '').replace(/[:–—-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (base) out.add(base);
  // e.g. "Pushpa: The Rule - Part 2" -> "Pushpa 2"
  const partMatch = String(name || '').match(/^([^:–—-]+).*?\bpart\s*(\d+)\b/i);
  if (partMatch) {
    const short = `${partMatch[1].trim()} ${partMatch[2]}`;
    out.add(short);
  }
  return [...out];
}

const settle = async (label, p) => {
  try {
    return await p;
  } catch (err) {
    console.warn(`[scraper:${label}] ${err.message}`);
    return [];
  }
};

/**
 * Collect torrents for a Stremio id.
 * movie:  tt1234567
 * series: tt1234567:1:2
 */
export async function findTorrents(type, id) {
  const [imdbId, season, episode] = id.split(':');
  const meta = await getMeta(type, imdbId);
  const name = meta?.name;
  const tasks = [
    settle('torrentio', torrentio(type, id)),
    settle('zilean', zilean(imdbId, season, episode)),
  ];

  if (type === 'movie') {
    tasks.push(settle('yts', yts(imdbId)));
    tasks.push(settle('tpb', apibay(imdbId)));
    if (name) {
      const year = meta.year ? String(meta.year).slice(0, 4) : '';
      const variants = titleVariants(name);
      const bestSolidQuery = variants.length > 1 ? variants[1] : year ? `${variants[0]} ${year}` : variants[0];
      tasks.push(settle('solid', solidtorrents(bestSolidQuery)));
      for (const v of variants) {
        const q = year ? `${v} ${year}` : v;
        tasks.push(settle('tpb-title', apibay(q)));
        tasks.push(settle('knaben', knaben(q)));
        tasks.push(settle('tcsv', torrentscsv(q)));
      }
    }
  } else {
    const s = String(season).padStart(2, '0');
    const e = String(episode).padStart(2, '0');
    tasks.push(settle('eztv', eztv(imdbId, season, episode)));
    if (name) {
      tasks.push(settle('tpb', apibay(`${name} S${s}E${e}`)));
      tasks.push(settle('tpb-pack', apibay(`${name} S${s}`)));
      tasks.push(settle('knaben', knaben(`${name} S${s}E${e}`)));
      tasks.push(settle('knaben-pack', knaben(`${name} S${s}`)));
      tasks.push(settle('solid-show', solidtorrents(name)));
      tasks.push(settle('tcsv', torrentscsv(`${name} S${s}E${e}`)));
    }
  }

  const all = (await Promise.all(tasks)).flat();

  // De-duplicate by infohash, keep the entry with the most seeders.
  const byHash = new Map();
  for (const t of all) {
    if (!/^[a-f0-9]{40}$/.test(t.infoHash)) continue;
    if (/\.(exe|msi|bat|cmd|scr|vbs|ps1|apk|dmg|iso|zip|rar|7z)\b/i.test(t.title)) continue;
    if (type === 'series' && t.source !== 'Torrentio' && t.source !== 'Zilean' && !matchesEpisode(t.title, season, episode)) continue;
    if (type === 'movie' && name && !looksLikeTitle(t.title, name, t.source)) continue;
    const prev = byHash.get(t.infoHash);
    if (!prev || t.seeders > prev.seeders) byHash.set(t.infoHash, t);
  }
  return { meta, torrents: [...byHash.values()] };
}

const norm = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();

function looksLikeTitle(release, name, source) {
  if (source === 'YTS' || source === 'Torrentio' || source === 'Zilean') return true; // matched by IMDb ID
  const r = norm(release);
  const variants = titleVariants(name);
  return variants.some((v) => {
    const words = norm(v).split(' ').filter((w) => w.length > 1 || /^\d+$/.test(w));
    if (!words.length) return true;
    const hit = words.filter((w) => r.includes(w)).length;
    return hit / words.length >= 0.75;
  });
}
