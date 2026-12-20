// User configuration is carried inside the addon URL, exactly like Debridio:
//   https://host/<base64(JSON)>/manifest.json
// Field names mirror Debridio's configure page so the encoded object is
// interchangeable: provider, providerKey, disableUncached, maxSize,
// maxReturnPerQuality, resolutions (ordered = priority), excludedQualities,
// preferredLang.

export const PROVIDERS = {
  realdebrid: 'RealDebrid',
  alldebrid: 'AllDebrid',
  premiumize: 'Premiumize',
  torbox: 'TorBox',
  debridlink: 'DebridLink',
};

export const RESOLUTIONS = ['8k', '4k', '1440p', '1080p', '720p', '480p', '360p', 'unknown'];

export const QUALITIES = [
  'BluRay REMUX', 'BluRay', 'UHDRip', 'HDRip', 'WEB-DL', 'WEBRip', 'BDRip', 'BRRip',
  'DVDRip', 'DVD', 'HDTV', 'SATRip', 'TVRip', 'R5', 'PPVRip', 'TeleCine', 'TeleSync', 'SCR', 'CAM',
];

export const DEFAULT_EXCLUDED = ['TeleCine', 'SCR', 'TeleSync', 'CAM'];

export function encodeConfig(cfg) {
  return Buffer.from(JSON.stringify(cfg), 'utf8').toString('base64url');
}

export function decodeConfig(str) {
  if (!str) return null;
  try {
    // Accept both base64url and standard base64 (btoa output).
    const normalized = str.replace(/-/g, '+').replace(/_/g, '/');
    const json = Buffer.from(normalized, 'base64').toString('utf8');
    return normalizeConfig(JSON.parse(json));
  } catch {
    return null;
  }
}

export function normalizeConfig(raw = {}) {
  const provider = String(raw.provider || '').toLowerCase();
  const resolutions = Array.isArray(raw.resolutions)
    ? raw.resolutions.filter((r) => RESOLUTIONS.includes(r))
    : [...RESOLUTIONS];
  const excludedQualities = Array.isArray(raw.excludedQualities)
    ? raw.excludedQualities.filter((q) => QUALITIES.includes(q))
    : [...DEFAULT_EXCLUDED];
  const maxSize = parseFloat(raw.maxSize);
  const maxReturn = parseInt(raw.maxReturnPerQuality, 10);
  return {
    provider: PROVIDERS[provider] ? provider : '',
    providerKey: String(raw.providerKey || '').trim(),
    disableUncached: Boolean(raw.disableUncached),
    maxSize: Number.isFinite(maxSize) && maxSize > 0 ? maxSize : 0,
    maxReturnPerQuality: Number.isFinite(maxReturn) && maxReturn > 0 ? maxReturn : 0,
    resolutions,
    excludedQualities,
    preferredLang: Array.isArray(raw.preferredLang) ? raw.preferredLang.map(String) : [],
    // Language before resolution in ranking (e.g. any Hindi 1080p above English 4K).
    langFirst: Boolean(raw.langFirst),
    // Hide Hindi line/cam-recorded audio.
    hideLineAudio: Boolean(raw.hideLineAudio),
    // Name of the configure-page preset the settings came from ('' = custom).
    preset: /^[a-z]{1,20}$/.test(raw.preset || '') ? raw.preset : '',
  };
}

export function isUsable(cfg) {
  return Boolean(cfg && cfg.provider && cfg.providerKey);
}
