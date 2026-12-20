// Option lists and defaults reverse-engineered from Debridio's configure page
// (public SvelteKit route bundle for /addons/debridio).

export const PROVIDERS = [
  { value: 'alldebrid', label: 'AllDebrid', keyUrl: 'https://alldebrid.com/apikeys/' },
  { value: 'debridlink', label: 'DebridLink', keyUrl: 'https://debrid-link.com/webapp/apikey' },
  { value: 'premiumize', label: 'Premiumize', keyUrl: 'https://www.premiumize.me/account' },
  { value: 'realdebrid', label: 'RealDebrid', keyUrl: 'https://real-debrid.com/apitoken' },
  { value: 'torbox', label: 'TorBox', keyUrl: 'https://torbox.app/settings' },
];

export const RESOLUTIONS = ['8k', '4k', '1440p', '1080p', '720p', '480p', '360p', 'unknown'];

export const QUALITIES = [
  'BluRay REMUX', 'BluRay', 'UHDRip', 'HDRip', 'WEB-DL', 'WEBRip', 'BDRip', 'BRRip', 'DVDRip', 'DVD',
  'HDTV', 'SATRip', 'TVRip', 'R5', 'PPVRip', 'TeleCine', 'TeleSync', 'SCR', 'CAM',
];

export const DEFAULT_EXCLUDED = ['TeleCine', 'SCR', 'TeleSync', 'CAM'];

export const LANGUAGES = {
  english: '🇬🇧', japanese: '🇯🇵', russian: '🇷🇺', italian: '🇮🇹', portuguese: '🇵🇹', spanish: '🇪🇸',
  castellano: '🇪🇸', latino: '🇲🇽', korean: '🇰🇷', chinese: '🇨🇳', taiwanese: '🇹🇼', french: '🇫🇷',
  german: '🇩🇪', dutch: '🇳🇱', hindi: '🇮🇳', telugu: '🇮🇳', tamil: '🇮🇳', polish: '🇵🇱',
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
  if (parts.length >= 2 && parts[parts.length - 1] === 'configure') return decodeConfig(parts[parts.length - 2]);
  return null;
}
