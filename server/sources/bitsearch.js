// Bitsearch HTML magnet scraper (strong German & Hindi coverage).
import { fetchJson, hasCached } from '../http.js';
import { HOUR, createHostGuard } from './util.js';

const guard = createHostGuard('bitsearch', { maxConcurrent: 1, minGapMs: 250, baseCooldownMs: 60_000, maxCooldownMs: 300_000 });

export function parseBitsearchHtml(html) {
  const decoded = String(html || '')
    .replace(/&#x3D;/gi, '=')
    .replace(/&amp;/gi, '&');
  const seen = new Set();
  const out = [];
  for (const m of decoded.matchAll(/magnet:\?[^"'<>]+/gi)) {
    const magnet = m[0];
    const hash = (magnet.match(/btih:([a-f0-9]{40})/i)?.[1] || '').toLowerCase();
    if (!hash || seen.has(hash)) continue;
    const dnRaw = magnet.match(/[?&]dn=([^&]+)/i)?.[1] || '';
    let title = '';
    try {
      title = decodeURIComponent(dnRaw.replace(/\+/g, ' '));
    } catch {
      title = dnRaw;
    }
    title = title.replace(/^\[bitsearch\.(?:to|eu)\]\s*/i, '').trim();
    if (!title) continue;
    seen.add(hash);
    out.push({ infoHash: hash, title, size: 0, seeders: 1, source: 'Bitsearch' });
  }
  return out;
}

async function search(query) {
  const url = `https://bitsearch.eu/search?q=${encodeURIComponent(query)}`;
  const data = await guard.run(
    () => fetchJson(url, {
      ttl: HOUR,
      timeout: 4500,
      headers: { 'user-agent': 'Mozilla/5.0', accept: 'text/html, */*' },
    }),
    { bypass: hasCached(url) },
  );
  return parseBitsearchHtml(data?.raw || '');
}

export default {
  id: 'bitsearch',
  tasks(ctx) {
    if (!ctx.name) return [];
    if (ctx.type === 'movie') {
      return [
        { label: 'bs-de', run: () => search(`${ctx.name} German`) },
        { label: 'bs-hi', run: () => search(`${ctx.name} Hindi`) },
      ];
    }
    return [
      { label: 'bs-de', run: () => search(`${ctx.name} German`) },
      { label: 'bs-ep-de', run: () => search(`${ctx.episodeQuery} German`) },
    ];
  },
};
