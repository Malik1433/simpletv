// Option lists and defaults reverse-engineered from Debridio's configure page
// (public SvelteKit route bundle for /addons/debridio).

export const PROVIDERS = [
  { value: 'alldebrid', label: 'AllDebrid', keyUrl: 'https://alldebrid.com/apikeys/' },
  { value: 'debridlink', label: 'DebridLink', keyUrl: 'https://debrid-link.com/webapp/apikey' },
  { value: 'easydebrid', label: 'EasyDebrid', keyUrl: 'https://easydebrid.com' },
  { value: 'offcloud', label: 'Offcloud', keyUrl: 'https://offcloud.com/#/account' },
  { value: 'premiumize', label: 'Premiumize', keyUrl: 'https://www.premiumize.me/account' },
  { value: 'realdebrid', label: 'RealDebrid', keyUrl: 'https://real-debrid.com/apitoken' },
  { value: 'torbox', label: 'TorBox', keyUrl: 'https://torbox.app/settings' },
  { value: 'p2p', label: 'Direct P2P (No Debrid)', keyUrl: '' },
];

export const RESOLUTIONS = ['8k', '4k', '1440p', '1080p', '720p', '480p', '360p', 'unknown'];

export const QUALITIES = [
  'BluRay REMUX', 'BluRay', 'UHDRip', 'HDRip', 'WEB-DL', 'WEBRip', 'BDRip', 'BRRip', 'DVDRip', 'DVD',
  'HDTV', 'SATRip', 'TVRip', 'R5', 'PPVRip', 'TeleCine', 'TeleSync', 'SCR', 'CAM',
];

export const DEFAULT_EXCLUDED = ['TeleCine', 'SCR', 'TeleSync', 'CAM'];

// Order = priority when several are picked (Hindi and Urdu first for this instance).
export const LANGUAGES = {
  hindi: '🇮🇳', urdu: '🇵🇰', english: '🇬🇧', japanese: '🇯🇵', russian: '🇷🇺', italian: '🇮🇹', portuguese: '🇵🇹', spanish: '🇪🇸',
  castellano: '🇪🇸', latino: '🇲🇽', korean: '🇰🇷', chinese: '🇨🇳', taiwanese: '🇹🇼', french: '🇫🇷',
  german: '🇩🇪', dutch: '🇳🇱', telugu: '🇮🇳', tamil: '🇮🇳', malayalam: '🇮🇳', kannada: '🇮🇳',
  bengali: '🇧🇩', punjabi: '🇮🇳', marathi: '🇮🇳', polish: '🇵🇱',
  lithuanian: '🇱🇹', latvian: '🇱🇻', estonian: '🇪🇪', czech: '🇨🇿', slovakian: '🇸🇰', slovenian: '🇸🇮',
  hungarian: '🇭🇺', romanian: '🇷🇴', bulgarian: '🇧🇬', serbian: '🇷🇸', croatian: '🇭🇷', ukrainian: '🇺🇦',
  greek: '🇬🇷', danish: '🇩🇰', finnish: '🇫🇮', swedish: '🇸🇪', norwegian: '🇳🇴', turkish: '🇹🇷',
  arabic: '🇸🇦', persian: '🇮🇷', hebrew: '🇮🇱', vietnamese: '🇻🇳', indonesian: '🇮🇩', malay: '🇲🇾', thai: '🇹🇭',
};

/** Base64url-encode a config object (UTF-8 safe). */
export function encodeConfig(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let bin = '';
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeConfig(str) {
  try {
    const b64 = str.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

/** Reads an existing config from /<config>/configure so users can edit their install. */
export function configFromLocation() {
  const parts = window.location.pathname.split('/').filter(Boolean);
  if (parts.length >= 2 && parts[parts.length - 1] === 'configure' && !/^c_/.test(parts[parts.length - 2])) {
    return decodeConfig(parts[parts.length - 2]);
  }
  return null;
}

/** The stored-config id when the page is opened as /c_xxx/configure. */
export function storedIdFromLocation() {
  const parts = window.location.pathname.split('/').filter(Boolean);
  if (parts.length >= 2 && parts[parts.length - 1] === 'configure' && /^c_[A-Za-z0-9_-]{22}(\.[A-Za-z0-9_.-]+)?$/.test(parts[parts.length - 2])) {
    return parts[parts.length - 2];
  }
  return null;
}

/** JSON call to the addon's own API. Throws an Error with the server's message. */
export async function api(method, path, body) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// Advanced filters (keep in sync with server/config.js).
export const ENCODES = ['AV1', 'HEVC', 'AVC', 'VC-1', 'XviD', 'DivX'];
export const VIDEO_TAGS = ['DV', 'HDR10+', 'HDR'];
export const AUDIO_FORMATS = ['Atmos', 'TrueHD', 'DTS:X', 'DTS-HD MA', 'DTS-HD', 'DTS', 'DD+', 'DD', 'AAC', 'FLAC', 'OPUS'];
export const DEDUPE_MODES = ['smart', 'hash', 'none'];
export const PROXY_TYPES = ['mediaflow', 'stremthru'];
export const SORT_KEYS = ['resolution', 'language', 'cached', 'quality', 'hdr', 'audio', 'episode', 'seeders', 'size'];
export const SORT_LABELS = {
  resolution: 'Resolution', language: 'Preferred language', cached: 'Cached (instant) first', quality: 'Source quality (REMUX > BluRay > WEB…)',
  hdr: 'Dolby Vision, HDR10+, HDR first', audio: 'Atmos, DTS:X and lossless audio first',
  episode: 'Exact episode before season pack', seeders: 'Most seeders', size: 'Biggest file',
};
export const TEMPLATE_FIELDS = [
  'provider', 'cached', 'res', 'quality', 'size', 'bitrate', 'seeders', 'langs', 'languages', 'subs', 'hindi', 'urdu',
  'codec', 'audio', 'channels', 'hdr', 'group', 'source', 'title', 'pack',
];
export const TMDB_CATALOG_OPTIONS = [
  { id: 'dc-de-movies', label: 'Germany Top Movies' },
  { id: 'dc-de-series', label: 'Germany Top Series' },
  { id: 'dc-hi-movies', label: 'Bollywood & Hindi Movies' },
  { id: 'dc-hi-series', label: 'Hindi & Urdu Series' },
  { id: 'dc-netflix-movies', label: 'Netflix Movies (DE)' },
  { id: 'dc-netflix-series', label: 'Netflix Series (DE)' },
  { id: 'dc-prime-movies', label: 'Prime Video Movies (DE)' },
  { id: 'dc-prime-series', label: 'Prime Video Series (DE)' },
  { id: 'dc-disney-movies', label: 'Disney+ Movies (DE)' },
  { id: 'dc-apple-series', label: 'Apple TV+ Series (DE)' },
];
