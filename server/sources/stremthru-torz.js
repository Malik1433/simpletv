// StremThru Torznab XML API scraper (movies & TV episodes by IMDb id).
import { fetchJson } from '../http.js';
import { HOUR } from './util.js';

function decodeXml(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

export function parseStremThruXml(xml) {
  const items = String(xml || '').match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
  const out = [];
  for (const block of items) {
    const titleMatch = block.match(/<title>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? decodeXml(titleMatch[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).trim() : '';
    if (!title || title === 'Invalid Magnet') continue;

    const attrs = {};
    for (const m of block.matchAll(/<torznab:attr[^>]*\bname="([^"]+)"[^>]*\bvalue="([^"]*)"/gi)) {
      attrs[m[1].toLowerCase()] = decodeXml(m[2]);
    }
    const guidHash = block.match(/<guid[^>]*>\s*([a-f0-9]{40})\s*<\/guid>/i)?.[1];
    const btihHash = block.match(/btih:([a-f0-9]{40})/i)?.[1];
    const infoHash = String(attrs.infohash || guidHash || btihHash || '').toLowerCase();
    if (!/^[a-f0-9]{40}$/.test(infoHash)) continue;

    const encLen = block.match(/<enclosure[^>]*\blength="(\d+)"/i)?.[1];
    const size = Number(attrs.size || encLen) || 0;
    const seeders = Number(attrs.seeders) || 1;
    const indexer = (attrs.indexername || '').trim();
    const audioLabels = attrs.audio ? [attrs.audio] : undefined;

    out.push({
      infoHash,
      title,
      size,
      seeders,
      source: indexer ? `StremThru|${indexer}` : 'StremThru',
      ...(audioLabels ? { audioLabels } : {}),
    });
    if (out.length >= 1500) break;
  }
  return out;
}

async function search(ctx, withEp = true) {
  const base = (process.env.STREMTHRU_TORZ_URL || 'https://stremthru.13377001.xyz').replace(/\/+$/, '').replace(/\/stremio\/torz$/i, '');
  const qs = ctx.type === 'series'
    ? new URLSearchParams({
        t: 'tvsearch',
        imdbid: ctx.imdbId,
        season: String(Number(ctx.season)),
        ...(withEp ? { ep: String(Number(ctx.episode)) } : {}),
      })
    : new URLSearchParams({ t: 'search', imdbid: ctx.imdbId });
  const data = await fetchJson(`${base}/v0/torznab/api?${qs}`, {
    ttl: HOUR,
    timeout: 4500,
    headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/xml, text/xml, */*' },
  });
  return parseStremThruXml(data?.raw || '');
}

export default {
  id: 'stremthru-torz',
  byImdb: true,
  tasks(ctx) {
    if (!ctx.imdbId?.startsWith('tt')) return [];
    if (ctx.type === 'series') {
      return [
        { label: 'stremthru-torz', run: () => search(ctx, true) },
        { label: 'stremthru-pack', run: () => search(ctx, false) },
      ];
    }
    return [{ label: 'stremthru-torz', run: () => search(ctx, true) }];
  },
};
