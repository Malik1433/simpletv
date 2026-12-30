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
  const isUsenet = t.kind === 'usenet';
  // DebridXtream recognizes /playback/ as direct. Only confirmed TorBox
  // hits get this route, which enforces cached-only even after the list expires.
  const route = isCached && ctx.providerShort === 'TB' ? 'playback' : isUsenet ? 'usenet' : 'resolve';
  const badge = isUsenet
    ? (isCached ? `[${ctx.providerShort} ⚡ NZB] ` : `[${ctx.providerShort} NZB] `)
    : (isCached ? `[${ctx.providerShort} ⚡] ` : `[${ctx.providerShort}] `);
  const resPart = RES_LABEL[t.resolution] || 'SD';
  const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');
  const metaParts = [
    isCached ? '⚡' : '',
    t.isPack ? '📦' : '',
    `📺 ${resPart}`,
    `💾 ${formatSize(t.size)}`,
    t.bitrateMbps ? `📡 ${t.bitrateMbps.toFixed(1)} Mbps` : '',
    isCached || t.directUrl ? '' : isUsenet ? (t.seeders ? `👤 ${t.seeders}` : '📰 NZB') : `👤 ${t.seeders || '???'}`,
    t.source ? `⚙️ ${t.source}` : '',
  ].filter(Boolean);
  const videoTech = [t.quality, t.encode].filter(Boolean).join(' · ');
  const audioTech = [...(t.audio || []), t.channels].filter(Boolean).join(' ');
  const techLine = [
    videoTech ? `🎞️ ${videoTech}` : '',
    audioTech ? `🔊 ${audioTech}` : '',
  ].filter(Boolean).join(' · ');
  const formattedLangs = (t.languages || []).map((l) => {
    const flag = LANGUAGES[l] ? `${LANGUAGES[l]} ` : '';
    let suffix = '';
    if (l === 'hindi' && t.hindi?.kind && !['subs', 'none', 'unknown'].includes(t.hindi.kind) && KIND_LABEL[t.hindi.kind]) {
      suffix = ` (${KIND_LABEL[t.hindi.kind]})`;
    } else if (l === 'urdu' && t.urdu?.kind && !['subs', 'none', 'unknown'].includes(t.urdu.kind) && KIND_LABEL[t.urdu.kind]) {
      suffix = ` (${KIND_LABEL[t.urdu.kind]})`;
    } else if (l === 'german' && t.german?.kind && !['subs', 'none', 'unknown'].includes(t.german.kind) && KIND_LABEL[t.german.kind]) {
      suffix = ` (${KIND_LABEL[t.german.kind]})`;
    }
    return `${flag}${cap(l)}${suffix}`;
  });
  const langParts = [t.audioLabel || '', ...formattedLangs].filter(Boolean);
  const subsText = t.subtitles?.length ? `📝 Subs: ${t.subtitles.map(cap).join(', ')}` : '';
  const tags = t.tracks;
  let audioState = t.audioState;
  if (!audioState) {
    if (tags) {
      if (tags.audio.length > 0 && !(tags.unknown > 0)) audioState = 'verified_container';
      else if (tags.audio.length > 0 && tags.unknown > 0) audioState = 'partial_container';
      else audioState = 'unknown_container';
    } else if (langParts.length > 0) {
      audioState = 'filename_inferred';
    } else if (subsText) {
      audioState = 'subtitle_only';
    } else {
      audioState = 'none';
    }
  }
  const audioTagEntries = tags ? [...tags.audio, ...(tags.unknown ? [tags.unknown + ' unknown'] : [])] : [];
  let langLine = '';
  if (audioState === 'verified_container' && tags) {
    langLine = [
      '✓ Verified container audio · Audio tags: ' + tags.audio.join(', '),
      tags.subtitles.length ? 'Subtitles: ' + tags.subtitles.join(', ') : '',
    ].filter(Boolean).join(' · ');
  } else if (audioState === 'partial_container' && tags) {
    langLine = [
      'Partial container audio · Audio tags: ' + audioTagEntries.join(', '),
      tags.subtitles.length ? 'Subtitles: ' + tags.subtitles.join(', ') : '',
    ].filter(Boolean).join(' · ');
  } else if (audioState === 'unknown_container' && tags) {
    langLine = [
      'Unknown audio language · Audio tags: ' + (tags.unknown ? tags.unknown + ' unknown' : 'none detected'),
      tags.subtitles.length ? 'Subtitles: ' + tags.subtitles.join(', ') : '',
    ].filter(Boolean).join(' · ');
  } else if (audioState === 'filename_inferred') {
    langLine = ctx.verifyTracks
      ? ['Filename-inferred (unverified) · ' + langParts.join(' · '), subsText].filter(Boolean).join(' · ')
      : [langParts.length ? `🗣️ ${langParts.join(' · ')}` : '', subsText].filter(Boolean).join(' · ');
  } else if (audioState === 'subtitle_only') {
    langLine = ctx.verifyTracks ? `Subtitle-only (audio unverified) · ${subsText}` : subsText;
  }
  const epPath = ctx.season ? `/${ctx.season}/${ctx.episode}` : '';
  const values = ctx.nameTemplate || ctx.titleTemplate ? templateValues(t, ctx) : null;
  const name = ctx.nameTemplate ? renderTemplate(ctx.nameTemplate, values) : `${badge}\nDebridCore${nameSuffix(t)}`;
  const title = ctx.titleTemplate
    ? renderTemplate(ctx.titleTemplate, values)
    : [t.displayTitle, metaParts.join(' · '), techLine, langLine].filter(Boolean).join('\n');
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
  const streamHash = isUsenet ? t.nzbHash : t.infoHash;
  return {
    name,
    title,
    url: `${ctx.baseUrl}/${route}/${ctx.encodedConfig}/${streamHash}${epPath}${ctx.contentId ? `?id=${encodeURIComponent(ctx.contentId)}` : ''}`,
    behaviorHints: {
      bingeGroup: isUsenet ? `simpletv-nzb-${t.nzbHash}` : `simpletv-${t.infoHash}`,
      videoSize: t.size || undefined,
      filename: t.displayTitle,
      ...(isCached ? { cached: true } : {}),
    },
  };
}
