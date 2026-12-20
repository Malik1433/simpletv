// Stage: turn a ranked stream into a Stremio stream object (Debridio-style text).
import { formatSize, LANGUAGES } from '../parse.js';

export const RES_LABEL = { '8k': '8k', '4k': '4k', '1440p': '1440p', '1080p': '1080p', '720p': '720p', '480p': '480p', '360p': '360p', unknown: 'SD' };

function nameSuffix(t) {
  const resText = RES_LABEL[t.resolution] || '';
  const videoFlags = [];
  if (t.tags.includes('DV')) videoFlags.push('DV');
  if (t.tags.includes('HDR10+')) videoFlags.push('HDR10+');
  else if (t.tags.includes('HDR')) videoFlags.push('HDR');
  const qBadge = t.quality === 'BluRay REMUX' ? 'REMUX' : t.resolution === 'unknown' && t.quality ? t.quality : '';
  const parts = [resText !== 'SD' ? resText : '', videoFlags.join('|'), qBadge].filter(Boolean);
  return parts.length ? ` ${parts.join(' ')}` : '';
}

/** @param ctx { baseUrl, encodedConfig, providerShort, season, episode } */
export function formatStream(t, ctx) {
  const isCached = t.cached === true;
  const badge = isCached ? `[${ctx.providerShort} ⚡] ` : `[${ctx.providerShort}] `;
  const resPart = RES_LABEL[t.resolution] || 'SD';
  const metaParts = [
    isCached ? '⚡' : '',
    t.isPack ? '📦' : '',
    `📺 ${resPart}`,
    `💾 ${formatSize(t.size)}`,
    isCached ? '' : `👤 ${t.seeders || '???'}`,
  ].filter(Boolean);
  const flags = [...new Set(t.languages.map((l) => LANGUAGES[l]).filter(Boolean))];
  const langParts = [t.audioLabel || '', ...flags].filter(Boolean);
  const epPath = ctx.season ? `/${ctx.season}/${ctx.episode}` : '';
  return {
    name: `${badge}\nSimpleTV${nameSuffix(t)}`,
    title: [t.displayTitle, `${isCached ? '' : ' '}${metaParts.join(' ')}  `, langParts.length ? `🌐 ${langParts.join('|')}` : '']
      .filter(Boolean)
      .join('\n'),
    url: `${ctx.baseUrl}/resolve/${ctx.encodedConfig}/${t.infoHash}${epPath}`,
    behaviorHints: {
      bingeGroup: `simpletv-${t.infoHash}`,
      videoSize: t.size || undefined,
      filename: t.displayTitle,
      ...(isCached ? { cached: true } : {}),
    },
  };
}
