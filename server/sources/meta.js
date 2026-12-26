// Title metadata from Cinemeta, used for title-based searches.
import { fetchJson, memo } from '../http.js';
import { HOUR } from './util.js';
import { inc } from '../metrics.js';

// Cinemeta sometimes supplies the international title without the original.
const originalTitles = new Map([
  ['tt0018770', 'La Chute de la maison Usher'],
  ['tt0018737', 'Die Büchse der Pandora'],
]);

async function lookup(type, imdbId, backup) {
  const host = backup ? 'cinemeta-live.strem.io' : 'v3-cinemeta.strem.io';
  const data = await fetchJson(`https://${host}/meta/${type}/${imdbId}.json`, {
    timeout: type === 'movie' ? 3000 : 6000, ttl: 0,
  });
  const meta = data?.meta;
  if (typeof meta?.name !== 'string' || !meta.name.trim() ||
      (meta.imdb_id && meta.imdb_id !== imdbId) || (meta.id?.startsWith('tt') && meta.id !== imdbId) ||
      (meta.type && meta.type !== type)) throw Error('Invalid title identity');
  if (backup) {
    const year = String(meta.year || meta.releaseInfo || '').slice(0,4);
    if (meta.imdb_id !== imdbId || meta.type !== 'movie' || !/^[0-9]{4}$/.test(year)) throw Error('Unconfirmed movie');
    return {...meta, year};
  }
  return meta;
}

async function imdbTitle(imdbId) {
  if (!/^tt\d+$/.test(imdbId)) return null;
  try {
    const data = await fetchJson(`https://v3.sg.media-imdb.com/suggestion/t/${imdbId}.json`, {
      timeout: 1500, ttl: HOUR,
    });
    const item = Array.isArray(data?.d) ? data.d.find((x) => x?.id === imdbId) : null;
    return typeof item?.l === 'string' && item.l.trim() ? item.l.trim() : null;
  } catch {
    return null;
  }
}

async function tvmazeAliases(imdbId) {
  if (!/^tt\d+$/.test(imdbId)) return [];
  try {
    const show = await fetchJson(`https://api.tvmaze.com/lookup/shows?imdb=${encodeURIComponent(imdbId)}`, {
      timeout: 1500, ttl: 6 * HOUR,
    });
    if (!show || !show.id) return [];
    const out = new Set();
    const add = (val) => {
      if (typeof val !== 'string') return;
      const s = val.trim();
      if (s.length < 3 || s.length > 100 || s.startsWith('-') || !/[a-zA-Z]{2}/.test(s)) return;
      out.add(s);
    };
    add(show.name);
    try {
      const akas = await fetchJson(`https://api.tvmaze.com/shows/${encodeURIComponent(show.id)}/akas`, {
        timeout: 1500, ttl: 6 * HOUR,
      });
      if (Array.isArray(akas)) {
        for (const a of akas) add(a?.name);
      }
    } catch {
      // keep show.name even if akas endpoint fails
    }
    return [...out];
  } catch {
    return [];
  }
}

async function wikidataMovieAliases(imdbId) {
  if (!/^tt\d+$/.test(imdbId)) return [];
  try {
    const query = `SELECT ?label ?orig WHERE { ?item wdt:P345 "${imdbId}". OPTIONAL { ?item wdt:P1476 ?orig. } OPTIONAL { ?item rdfs:label ?label. FILTER(LANG(?label) IN ("en","de")) } } LIMIT 6`;
    const data = await fetchJson(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`, {
      timeout: 1500,
      ttl: 6 * HOUR,
      headers: { 'user-agent': 'DebridCore/1.3 (+https://addon.tvonnet.xyz)', accept: 'application/sparql-results+json' },
    });
    const rows = data?.results?.bindings;
    if (!Array.isArray(rows)) return [];
    const out = new Set();
    for (const row of rows) {
      for (const val of [row?.orig?.value, row?.label?.value]) {
        if (typeof val !== 'string') continue;
        const s = val.trim();
        if (s.length < 3 || s.length > 100 || s.startsWith('-') || !/[a-zA-Z]{2}/.test(s)) continue;
        out.add(s);
      }
    }
    return [...out];
  } catch {
    return [];
  }
}

const live = memo(HOUR / 12, async (type, imdbId) => {
  let timer;
  try {
    const imdbPromise = imdbTitle(imdbId);
    const tvmazePromise = type === 'series' ? tvmazeAliases(imdbId) : Promise.resolve([]);
    const wikidataPromise = type === 'movie' ? wikidataMovieAliases(imdbId) : Promise.resolve([]);
    const primary = lookup(type, imdbId, false);
    let meta;
    if (type !== 'movie') {
      meta = await primary;
    } else {
      // Only a slow or unavailable primary triggers a second public lookup.
      // Keep waiting for the primary if the secondary has the wrong identity.
      let begin;
      const delay = new Promise(resolve => { begin = resolve; timer = setTimeout(resolve, 220); });
      primary.catch(begin);
      const backup = delay.then(() => {
        inc('index.backup_attempt');
        return lookup(type, imdbId, true);
      });
      const winner = await Promise.any([primary.then(value => ({value})), backup.then(value => ({value, backup:true}))]);
      if (winner.backup) inc('index.backup_used');
      meta = winner.value;
    }
    const aliases = new Set(Array.isArray(meta.aliases) ? meta.aliases.filter((x) => typeof x === 'string' && x.trim()) : []);
    const original = type === 'movie' && originalTitles.get(imdbId);
    if (original) aliases.add(original);
    const [canonical, tvAliases, wdAliases] = await Promise.all([imdbPromise, tvmazePromise, wikidataPromise]);
    let name = meta.name;
    if (canonical && canonical.toLowerCase() !== String(meta.name).trim().toLowerCase()) {
      aliases.add(meta.name);
      name = canonical;
    }
    for (const a of [...tvAliases, ...wdAliases]) {
      if (a.toLowerCase() !== String(name).trim().toLowerCase()) aliases.add(a);
    }
    const aliasList = [...aliases];
    return (name !== meta.name || aliasList.length) ? { ...meta, name, aliases: aliasList } : meta;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}, value => Boolean(value?.name));

// Store only public fields used by matching and ranking, never artwork or links.
export async function getMeta(type, imdbId, db = null) {
  if (!db?.titles) return live(type, imdbId);
  const key = type + ':' + imdbId;
  const ttl = type === 'series' ? HOUR / 12 : 6 * HOUR;
  let row;
  try {
    row = db.titles.get(key);
    if (row?.meta?.name && Date.now() - row.at < ttl) {
      inc('index.title_hit');
      return row.meta;
    }
  } catch { inc('index.read_error'); }
  const meta = await live(type, imdbId);
  if (!meta) {
    // An outdated episode list cannot establish whether a new episode exists.
    if (type === 'movie' && row?.meta?.name && Date.now() - row.at < 24 * HOUR) {
      inc('index.movie_fallback');
      return row.meta;
    }
    return null;
  }
  const {name, year, releaseInfo, country, runtime, originalTitle, aliases, videos} = meta;
  const compact = {name, year, releaseInfo, country, runtime, originalTitle,
    aliases: Array.isArray(aliases) ? aliases.filter(x => typeof x === 'string').slice(0, 40) : [],
    videos: type === 'series' && Array.isArray(videos)
      ? videos.filter(Boolean).map(({id,season,episode,released}) => ({id,season,episode,released})) : undefined};
  try {
    db.titles.put(key, compact);
  } catch { inc('index.write_error'); }
  return compact;
}
