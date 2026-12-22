// Stage: turn a ranked stream into a Stremio stream object (Debridio-style text).
import { formatSize, LANGUAGES } from '../parse.js';
import { KIND_LABEL } from '../lang.js';
import { renderTemplate, templateValues } from './template.js';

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

/** @param ctx { baseUrl, encodedConfig, providerShort, season, episode, nameTemplate?, titleTemplate? } */
export function formatStream(t, ctx) {
  const isCached = t.cached === true;
  // DebridXtream recognizes /playback/ as direct. Only confirmed TorBox
  // hits get this route, which enforces cached-only even after the list expires.
  const route = isCached && ctx.providerShort === 'TB' ? 'playback' : 'resolve';
  const badge = isCached ? `[${ctx.providerShort} ⚡] ` : `[${ctx.providerShort}] `;
  const resPart = RES_LABEL[t.resolution] || 'SD';
  const metaParts = [
    isCached ? '⚡' : '',
    t.isPack ? '📦' : '',
    `📺 ${resPart}`,
    `💾 ${formatSize(t.size)}`,
    isCached || t.directUrl ? '' : `👤 ${t.seeders || '???'}`,
  ].filter(Boolean);
  const flags = [...new Set(t.languages.map((l) => LANGUAGES[l]).filter(Boolean))];
  // A country flag alone cannot distinguish Hindi from Tamil or Telugu.
  const labels = t.languages.map(l => l[0].toUpperCase() + l.slice(1));
  const langParts = [t.audioLabel || '', ...flags, labels.join(', ')].filter(Boolean);
  const kinds = [
    t.hindi && KIND_LABEL[t.hindi.kind] && t.hindi.kind !== 'subs' ? `Hindi ${KIND_LABEL[t.hindi.kind]}` : '',
    t.urdu && KIND_LABEL[t.urdu.kind] && t.urdu.kind !== 'subs' ? `Urdu ${KIND_LABEL[t.urdu.kind]}` : '',
  ].filter(Boolean);
  const tags = t.tracks;
  const trackLine = tags ? [
    'Audio tags: ' + [...tags.audio, ...(tags.unknown ? [tags.unknown + ' unknown'] : [])].join(', '),
    tags.subtitles.length ? 'Subtitles: ' + tags.subtitles.join(', ') : '',
  ].filter(Boolean).join(' · ') : ctx.verifyTracks && langParts.length ? 'Release label · ' + langParts.join('|') : '';
  const epPath = ctx.season ? `/${ctx.season}/${ctx.episode}` : '';
  const values = ctx.nameTemplate || ctx.titleTemplate ? templateValues(t, ctx) : null;
  const name = ctx.nameTemplate ? renderTemplate(ctx.nameTemplate, values) : `${badge}\nDebridCore${nameSuffix(t)}`;
  const title = ctx.titleTemplate ? renderTemplate(ctx.titleTemplate, values) : [t.displayTitle, `${isCached ? '' : ' '}${metaParts.join(' ')}  `, trackLine || (langParts.length ? `🌐 ${langParts.join('|')}${kinds.length ? ` · ${kinds.join(', ')}` : ''}` : '')]
    .filter(Boolean)
    .join('\n');
  if (ctx.providerShort === 'P2P') {
    return {
      name,
      title,
      infoHash: t.infoHash,
      behaviorHints: {
        bingeGroup: `simpletv-${t.infoHash}`,
        videoSize: t.size || undefined,
        filename: t.displayTitle,
      },
    };
  }
  return {
    name,
    title,
    url: `${ctx.baseUrl}/${route}/${ctx.encodedConfig}/${t.infoHash}${epPath}${ctx.contentId ? `?id=${encodeURIComponent(ctx.contentId)}` : ''}`,
    behaviorHints: {
      bingeGroup: `simpletv-${t.infoHash}`,
      videoSize: t.size || undefined,
      filename: t.displayTitle,
      ...(isCached ? { cached: true } : {}),
    },
  };
}
