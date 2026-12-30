// Custom stream text. Users write templates like
//   name:  "{provider}{cached} {res}"
//   title: "{title}\n[💾 {size}] [👤 {seeders}] [{langs}][ · Hindi {hindi}]"
// {field} is replaced by the value (empty if unknown). A [...] segment is
// dropped when every field inside it is empty, so separators don't dangle.
// "\n" (typed as backslash-n) starts a new line.
import { formatSize, LANGUAGES } from '../parse.js';
import { KIND_LABEL } from '../lang.js';

export const TEMPLATE_FIELDS = [
  'provider', 'cached', 'res', 'quality', 'size', 'bitrate', 'seeders', 'langs', 'languages', 'subs', 'hindi', 'urdu',
  'codec', 'audio', 'channels', 'hdr', 'group', 'source', 'title', 'pack', 'audioVerified', 'audioSource', 'audioState',
];

const AUDIO_STATE_LABEL = {
  verified_container: 'Verified container',
  partial_container: 'Partial container',
  unknown_container: 'Unknown audio',
  filename_inferred: 'Filename inferred',
  subtitle_only: 'Subtitle only',
};

const RES_LABEL = { '8k': '8K', '4k': '4K', '1440p': '1440p', '1080p': '1080p', '720p': '720p', '480p': '480p', '360p': '360p', unknown: 'SD' };

export function templateValues(t, ctx) {
  const kind = (info) => (info && info.kind !== 'subs' && info.kind !== 'none' ? KIND_LABEL[info.kind] || '' : '');
  const cap = (l) => (l ? l[0].toUpperCase() + l.slice(1) : '');
  return {
    provider: ctx.providerShort || '',
    cached: t.cached === true ? '⚡' : '',
    res: RES_LABEL[t.resolution] || '',
    quality: t.quality || '',
    size: t.size ? formatSize(t.size) : '',
    bitrate: t.bitrateMbps ? `${t.bitrateMbps.toFixed(1)} Mbps` : '',
    seeders: t.cached === true || !t.seeders ? '' : String(t.seeders),
    langs: [...new Set((t.languages || []).map((l) => LANGUAGES[l]).filter(Boolean))].join(''),
    languages: (t.languages || []).map(cap).join(', '),
    subs: (t.subtitles || []).map(cap).join(', '),
    hindi: kind(t.hindi),
    urdu: kind(t.urdu),
    codec: t.encode || '',
    audio: (t.audio || []).join(' '),
    channels: t.channels || '',
    hdr: (t.tags || []).filter((g) => g === 'DV' || g.startsWith('HDR')).join(' '),
    group: t.releaseGroup || '',
    source: t.source || '',
    title: t.displayTitle || t.title || '',
    pack: t.isPack ? '📦' : '',
    audioVerified: t.audioVerified ? 'Verified' : '',
    audioSource: t.audioSource || (t.audioVerified ? 'container' : (t.languages?.length || t.audioLabel ? 'filename' : 'none')),
    audioState: AUDIO_STATE_LABEL[t.audioState] || '',
  };
}

const FIELD = /\{([a-zA-Z]+)\}/g;

export function renderTemplate(tpl, values) {
  const fill = (s) => s.replace(FIELD, (m, k) => (k in values ? values[k] : m));
  const out = String(tpl)
    .replace(/\\n/g, '\n')
    .replace(/\[([^[\]]*)\]/g, (whole, inner) => {
      const keys = [...inner.matchAll(FIELD)].map((m) => m[1]).filter((k) => k in values);
      if (keys.length && keys.every((k) => !values[k])) return '';
      return fill(inner);
    });
  return fill(out)
    .split('\n')
    .map((l) => l.replace(/[ \t]{2,}/g, ' ').trimEnd())
    .filter(Boolean)
    .join('\n');
}
