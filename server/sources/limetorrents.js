// LimeTorrents RSS scraper (strong German & Hindi coverage).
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

export function parseLimeTorrentsRss(xml) {
  const items = String(xml || '').match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
  const out = [];
  for (const block of items) {
    const title = decodeXml(block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '').trim();
    if (!title) continue;
    const hash = (
      block.match(/itorrents\.[^/]+\/torrent\/([a-f0-9]{40})\.torrent/i)?.[1]
      || block.match(/btih:([a-f0-9]{40})/i)?.[1]
      || ''
    ).toLowerCase();
    if (!hash) continue;
    const size = Number(block.match(/<size>(\d+)<\/size>/i)?.[1]) || 0;
    const seeders = Number(block.match(/Seeds:\s*(\d+)/i)?.[1]) || 0;
    out.push({ infoHash: hash, title, size, seeders, source: 'LimeTorrents' });
  }
  return out;
}

let cooldownUntil = 0;

async function search(query) {
  if (Date.now() < cooldownUntil) return [];
  try {
    const data = await fetchJson(`https://www.limetorrents.fun/searchrss/${encodeURIComponent(query)}/`, {
      ttl: HOUR,
      timeout: 6500,
      headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/rss+xml, text/xml, */*' },
    });
    return parseLimeTorrentsRss(data?.raw || '');
  } catch (err) {
    if (err.status === 429 || err.status === 503 || err.name === 'AbortError' || err.name === 'TimeoutError') {
      cooldownUntil = Date.now() + 60_000;
      return [];
    }
    throw err;
  }
}

export default {
  id: 'limetorrents',
  tasks(ctx) {
    if (!ctx.name) return [];
    if (ctx.type === 'movie') {
      return [
        { label: 'lime-de', run: () => search(`${ctx.name} German`) },
        { label: 'lime-hi', run: () => search(`${ctx.name} Hindi`) },
      ];
    }
    return [
      { label: 'lime-ep-de', run: () => search(`${ctx.episodeQuery} German`) },
      { label: 'lime-season-de', run: () => search(`${ctx.seasonQuery} German`) },
    ];
  },
};
