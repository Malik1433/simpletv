// Extra Stremio addons the user adds (e.g. a private Torrentio or Comet
// instance). Their torrent streams (infoHash) join the pipeline and are
// resolved through the user's own debrid like any other torrent. Direct
// links are ignored except for explicitly enabled AIOStreams Instant TB results.
// Per user: results are never written to the shared database.
import { matchesTitle } from '../content-match.js';
import { matchesEpisode, LANGUAGES, parseResolution } from '../parse.js';
import { safeFetchJson } from '../ssrf.js';
import { parseSizeText } from './util.js';

function addonName(base) {
  try {
    return new URL(base).hostname.replace(/^www\./, '').split('.').slice(-2).join('.');
  } catch {
    return 'Addon';
  }
}

export function parseAddonStreams(data, label) {
  return (Array.isArray(data?.streams) ? data.streams : [])
    .filter((s) => s && typeof s.infoHash === 'string' && /^[a-f0-9]{40}$/i.test(s.infoHash))
    .map((s) => {
      const text = `${s.title || ''}\n${s.description || ''}`;
      const seed = text.match(/👤\s*(\d+)/);
      const size = text.match(/💾\s*([\d.]+\s*(?:TB|GB|MB|KB))/i);
      const lines = String(s.title || s.description || '').split('\n');
      return {
        infoHash: s.infoHash.toLowerCase(),
        title: String(s.behaviorHints?.filename || lines[0] || '').slice(0, 300),
        size: Number(s.behaviorHints?.videoSize) || (size ? parseSizeText(size[1]) : 0),
        seeders: seed ? Number(seed[1]) : 0,
        source: label,
        scope: 'user',
        byId: true, // looked up by Stremio id, so the title is trusted
        ...(Number.isInteger(s.fileIdx) ? { fileIdx: s.fileIdx } : {}),
      };
    });
}

const AIO = 'https://aiostreams.elfhosted.com';

// Never request playback here. Keep provider URLs out of shared discovery,
// torrent checks, logs and storage. The player receives the original URL.
export function aioStreams(data, base, ctx) {
  if (!ctx.user?.includeAioInstant || ctx.user.provider !== 'torbox' ||
      !base.startsWith(AIO + '/stremio/') || !ctx.meta?.name || !Array.isArray(data?.streams)) return [];
  const out = [];
  for (const s of data.streams) {
    if (typeof s?.url !== 'string' || !s.url.startsWith(AIO + '/') || s.url.length > 8192 ||
        !/\(Instant TB\)/i.test(s.name) || /uncached|not cached|⏳/i.test(s.name)) continue;
    let u;
    try { u = new URL(s.url); } catch { continue; }
    if (u.origin !== AIO || u.username || u.password || !/\/playback\/.+/.test(u.pathname)) continue;
    const title = s.behaviorHints?.filename;
    if (typeof title !== 'string' || title.length > 300 || /[\/\\\r\n]/.test(title) ||
        !(/\.(mkv|mp4|webm|m4v|avi|mov|ts|m2ts)$/i.test(title) ||
          (/\([\w-]{2,60}\)$/.test(title) && /\b(?:HEVC|AVC|x26[45])\b/i.test(title) && parseResolution(title) !== 'unknown')) ||
        !matchesTitle(title, ctx.meta, ctx.type)) continue;
    if (ctx.type === 'series' && !matchesEpisode(title, ctx.season, ctx.episode, {allowPack:false})) continue;
    const size = Number(s.behaviorHints.videoSize);
    const description = String(s.description || '').slice(0, 2048);
    const audio = description.match(/^Languages:[ \t]*([^|\r\n]+)/im)?.[1] || '';
    const audioLabels = audio.split(',').map(x => x.trim().toLowerCase()).filter(x => Object.hasOwn(LANGUAGES, x));
    const listedSize = description.match(/^Size:[ \t]*([\d.]+\s*(?:GB|MB|TB))/im)?.[1];
    out.push({title, audioLabels, listedResolution:parseResolution(s.name), directUrl:u.href, source:'AIOStreams', scope:'user',
      size:Number.isSafeInteger(size) && size > 0 ? size : parseSizeText(listedSize)});
    if (out.length >= 100) break;
  }
  return out;
}

export default {
  id: 'addons',
  perUser: true,
  tasks: (ctx) =>
    (ctx.user?.addons || []).map((base) => ({
      label: `addon:${addonName(base)}`,
      run: async () => {
        const path = `/stream/${ctx.type}/${encodeURIComponent(ctx.id)}.json`;
        const aio = ctx.user.includeAioInstant && base.startsWith(AIO + '/stremio/');
        const data = await safeFetchJson(base + path, { timeout: aio ? 8000 : 4000 });
        return [...parseAddonStreams(data, addonName(base)), ...aioStreams(data, base, ctx)];
      },
    })),
};
