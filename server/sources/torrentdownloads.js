// TorrentDownloads RSS scraper (strong German scene DL/Dub + Hindi coverage).
import { fetchJson } from '../http.js';
import { HOUR } from './util.js';

function decodeXml(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

export function parseTorrentDownloadsRss(xml) {
  const items = String(xml || '').match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
  const out = [];
  for (const block of items) {
    const infoHash = (block.match(/<info_hash>([a-f0-9]{40})<\/info_hash>/i)?.[1] || '').toLowerCase();
    if (!infoHash) continue;
    const title = decodeXml(block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '').trim();
    if (!title) continue;
    const size = Number(block.match(/<size>(\d+)<\/size>/i)?.[1]) || 0;
    const seeders = Number(block.match(/<seeders>(\d+)<\/seeders>/i)?.[1]) || 0;
    out.push({ infoHash, title, size, seeders, source: 'TorrentDownloads' });
  }
  return out;
}

async function search(query) {
  const data = await fetchJson(`https://www.torrentdownloads.pro/rss.xml?type=search&search=${encodeURIComponent(query)}`, {
    ttl: HOUR,
    timeout: 4500,
    headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/rss+xml, text/xml, */*' },
  });
  return parseTorrentDownloadsRss(data?.raw || '');
}

export default {
  id: 'torrentdownloads',
  tasks(ctx) {
    if (!ctx.name) return [];
    if (ctx.type === 'movie') {
      const qTitle = ctx.year ? `${ctx.name} ${ctx.year}` : ctx.name;
      return [
        { label: 'td-de', run: () => search(`${ctx.name} German`) },
        { label: 'td-de-dl', run: () => search(`${ctx.name} German DL`) },
        { label: 'td-hi', run: () => search(`${ctx.name} Hindi`) },
        { label: 'td', run: () => search(qTitle) },
      ];
    }
    return [
      { label: 'td-ep-de', run: () => search(`${ctx.episodeQuery} German`) },
      { label: 'td-season-de', run: () => search(`${ctx.seasonQuery} German`) },
      { label: 'td-ep', run: () => search(ctx.episodeQuery) },
      { label: 'td-hi', run: () => search(`${ctx.name} Hindi`) },
    ];
  },
};
