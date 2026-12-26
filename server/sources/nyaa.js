// Nyaa public RSS scraper (anime, Asian dramas, and international series/movies).
import { fetchJson } from '../http.js';
import { HOUR, parseSizeText, decodeXml } from './util.js';

export function parseNyaaRss(xml) {
  const items = String(xml || '').match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
  const out = [];
  for (const block of items) {
    const infoHash = (block.match(/<nyaa:infoHash>([a-f0-9]{40})<\/nyaa:infoHash>/i)?.[1] || '').toLowerCase();
    if (!infoHash) continue;
    const titleRaw = block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '';
    const title = decodeXml(titleRaw).trim();
    if (!title) continue;
    const sizeRaw = block.match(/<nyaa:size>([^<]+)<\/nyaa:size>/i)?.[1] || '';
    const size = parseSizeText(sizeRaw.replace(/iB/i, 'B'));
    const seeders = Number(block.match(/<nyaa:seeders>(\d+)<\/nyaa:seeders>/i)?.[1]) || 0;
    out.push({ infoHash, title, size, seeders, source: 'Nyaa' });
  }
  return out;
}

async function search(query) {
  const data = await fetchJson(`https://nyaa.si/?page=rss&q=${encodeURIComponent(query)}`, {
    ttl: HOUR,
    timeout: 4000,
    headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/rss+xml, application/xml, text/xml, */*' },
  });
  return parseNyaaRss(data?.raw || '');
}

export default {
  id: 'nyaa',
  tasks: (ctx) => {
    const q = ctx.episodeQuery || ctx.movieQueries?.[0];
    const tasks = q ? [{ label: 'nyaa', run: () => search(q) }] : [];
    if (ctx.type === 'series' && ctx.aliasEpisodeQueries?.length) {
      tasks.push({ label: 'nyaa-alias', run: () => search(ctx.aliasEpisodeQueries[0]) });
    }
    return tasks;
  },
};
