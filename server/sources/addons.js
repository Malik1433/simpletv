// Extra Stremio addons the user adds (e.g. a private Torrentio or Comet
// instance). Their torrent streams (infoHash) join the pipeline and are
// resolved through the user's own debrid like any other torrent. Direct
// links from those addons are ignored: SimpleTV only plays what it can check.
// Per user: results are never written to the shared database.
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

export default {
  id: 'addons',
  perUser: true,
  tasks: (ctx) =>
    (ctx.user?.addons || []).map((base) => ({
      label: `addon:${addonName(base)}`,
      run: async () => {
        const path = `/stream/${ctx.type}/${encodeURIComponent(ctx.id)}.json`;
        return parseAddonStreams(await safeFetchJson(base + path, { timeout: 4000 }), addonName(base));
      },
    })),
};
