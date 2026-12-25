// TorrentDownloads RSS scraper (strong German scene DL/Dub + Hindi coverage).
import { fetchJson, hasCached } from '../http.js';
import { HOUR, decodeXml, createHostGuard } from './util.js';

const guard = createHostGuard('torrentdownloads', { maxConcurrent: 1, minGapMs: 250, baseCooldownMs: 60_000, maxCooldownMs: 300_000 });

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
  const url = `https://www.torrentdownloads.pro/rss.xml?type=search&search=${encodeURIComponent(query)}`;
  const data = await guard.run(
    () => fetchJson(url, {
      ttl: HOUR,
      timeout: 6500,
      headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/rss+xml, text/xml, */*' },
    }),
    { bypass: hasCached(url) },
  );
  return parseTorrentDownloadsRss(data?.raw || '');
}

export default {
  id: 'torrentdownloads',
  tasks(ctx) {
    if (!ctx.name) return [];
    if (ctx.type === 'movie') {
      return [
        { label: 'td-de', run: () => search(`${ctx.name} German`) },
        { label: 'td-hi', run: () => search(`${ctx.name} Hindi`) },
      ];
    }
    return [
      { label: 'td-ep-de', run: () => search(`${ctx.episodeQuery} German`) },
      { label: 'td-season-de', run: () => search(`${ctx.seasonQuery} German`) },
    ];
  },
};
