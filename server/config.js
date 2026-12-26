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
  easydebrid: 'EasyDebrid',
  offcloud: 'Offcloud',
  p2p: 'Direct P2P (No Debrid)',
};

export const RESOLUTIONS = ['8k', '4k', '1440p', '1080p', '720p', '480p', '360p', 'unknown'];

export const QUALITIES = [
  'BluRay REMUX', 'BluRay', 'UHDRip', 'HDRip', 'WEB-DL', 'WEBRip', 'BDRip', 'BRRip',
  'DVDRip', 'DVD', 'HDTV', 'SATRip', 'TVRip', 'R5', 'PPVRip', 'TeleCine', 'TeleSync', 'SCR', 'CAM',
];

export const DEFAULT_EXCLUDED = ['TeleCine', 'SCR', 'TeleSync', 'CAM'];

export const ENCODES = ['AV1', 'HEVC', 'AVC', 'VC-1', 'XviD', 'DivX'];
export const VIDEO_TAGS = ['DV', 'HDR10+', 'HDR'];
export const AUDIO_FORMATS = ['Atmos', 'TrueHD', 'DTS:X', 'DTS-HD MA', 'DTS-HD', 'DTS', 'DD+', 'DD', 'AAC', 'FLAC', 'OPUS'];
export const DEDUPE_MODES = ['smart', 'hash', 'none'];
export const PROXY_TYPES = ['mediaflow', 'stremthru'];
// Stackable sort: the user orders these; an empty list keeps the classic order.
export const SORT_KEYS = ['resolution', 'language', 'cached', 'quality', 'hdr', 'audio', 'episode', 'seeders', 'size'];
export const MAX_ADDONS = 5;
export const MAX_EXTRA_PROVIDERS = 2;
export const MAX_USER_NEWZNAB = 5;
export const TMDB_CATALOG_IDS = [
  'dc-de-movies', 'dc-de-series', 'dc-hi-movies', 'dc-hi-series',
  'dc-netflix-movies', 'dc-netflix-series', 'dc-prime-movies', 'dc-prime-series',
  'dc-disney-movies', 'dc-apple-series',
];

const strList = (v, { max = 20, len = 40 } = {}) =>
  (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : [])
    .map((s) => String(s).trim().toLowerCase().slice(0, len))
    .filter(Boolean)
    .slice(0, max);
const subset = (v, allowed) => (Array.isArray(v) ? [...new Set(v.filter((x) => allowed.includes(x)))] : []);
const text = (v, len) => String(v || '').slice(0, len);

/** Safe http(s) URL normalized without trailing slash, or ''. */
export function safeHttpUrl(raw) {
  if (!raw) return '';
  try {
    const u = new URL(String(raw).trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    if (u.username || u.password) return '';
    u.hash = '';
    u.search = '';
    return u.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

/** An addon manifest URL -> its base (without /manifest.json). Shape only; the SSRF guard runs at fetch time. */
export function addonBase(raw) {
  try {
    const u = new URL(String(raw).trim().replace(/^stremio:\/\//i, 'https://'));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    u.hash = '';
    u.search = '';
    return u.toString().replace(/\/manifest\.json$/i, '').replace(/\/+$/, '');
  } catch {
    return null;
  }
}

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
  const maxSizeEpisode = parseFloat(raw.maxSizeEpisode);
  const maxReturn = parseInt(raw.maxReturnPerQuality, 10);
  const maxTotal = parseInt(raw.maxTotalResults, 10);
  return {
    provider: PROVIDERS[provider] ? provider : '',
    providerKey: String(raw.providerKey || '').trim(),
    disableUncached: Boolean(raw.disableUncached),
    includeAioInstant: raw.includeAioInstant === true,
    verifyTracks: raw.verifyTracks === true,
    maxSize: Number.isFinite(maxSize) && maxSize > 0 ? maxSize : 0,
    maxSizeEpisode: Number.isFinite(maxSizeEpisode) && maxSizeEpisode > 0 ? maxSizeEpisode : 0,
    maxReturnPerQuality: Number.isFinite(maxReturn) && maxReturn > 0 ? maxReturn : 0,
    maxTotalResults: Number.isFinite(maxTotal) && maxTotal > 0 ? maxTotal : 0,
    resolutions,
    excludedQualities,
    preferredLang: Array.isArray(raw.preferredLang) ? raw.preferredLang.map(String) : [],
    // Language before resolution in ranking (e.g. any Hindi 1080p above English 4K).
    langFirst: Boolean(raw.langFirst),
    // Hide Hindi line/cam-recorded audio.
    hideLineAudio: Boolean(raw.hideLineAudio),
    // Name of the configure-page preset the settings came from ('' = custom).
    preset: /^[a-z]{1,20}$/.test(raw.preset || '') ? raw.preset : '',
    // Advanced filters (Phase 4)
    includeKeywords: strList(raw.includeKeywords),
    excludeKeywords: strList(raw.excludeKeywords),
    requireRegex: text(raw.requireRegex, 120),
    excludeRegex: text(raw.excludeRegex, 120),
    minSeeders: Math.max(0, parseInt(raw.minSeeders, 10) || 0),
    minSize: Math.max(0, parseFloat(raw.minSize) || 0),
    excludeEncodes: subset(raw.excludeEncodes, ENCODES),
    excludeTags: subset(raw.excludeTags, VIDEO_TAGS),
    excludeAudio: subset(raw.excludeAudio, AUDIO_FORMATS),
    exclude3D: Boolean(raw.exclude3D),
    excludePacks: Boolean(raw.excludePacks),
    excludeUnknownSize: Boolean(raw.excludeUnknownSize),
    dedupeMode: DEDUPE_MODES.includes(raw.dedupeMode) ? raw.dedupeMode : 'smart',
    proxyType: PROXY_TYPES.includes(raw.proxyType) ? raw.proxyType : '',
    proxyUrl: safeHttpUrl(raw.proxyUrl).slice(0, 200),
    proxyPassword: text(raw.proxyPassword, 120),
    useStremThruCache: Boolean(raw.useStremThruCache),
    enableCatalog: Boolean(raw.enableCatalog),
    enableDiscoveryCatalogs: Boolean(raw.enableDiscoveryCatalogs),
    tmdbCatalogs: subset(raw.tmdbCatalogs, TMDB_CATALOG_IDS),
    sortOrder: subset(raw.sortOrder, SORT_KEYS),
    nameTemplate: text(raw.nameTemplate, 300),
    titleTemplate: text(raw.titleTemplate, 600),
    addons: (Array.isArray(raw.addons) ? raw.addons : []).map(addonBase).filter(Boolean).slice(0, MAX_ADDONS),
    userNewznab: normalizeUserNewznab(raw.userNewznab),
    // Backup debrid accounts (Phase 5): a torrent cached on any of them plays from there.
    extraProviders: normalizeExtras(raw.extraProviders, provider),
    ...(raw.ownerUserId && /^u_[A-Za-z0-9_-]{8,32}$/.test(raw.ownerUserId) ? { ownerUserId: raw.ownerUserId } : {}),
  };
}

function normalizeUserNewznab(list) {
  const seen = new Set();
  const out = [];
  for (const e of Array.isArray(list) ? list : []) {
    const url = safeHttpUrl(e?.url).slice(0, 200);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({
      name: String(e?.name || '').trim().slice(0, 40),
      url,
      apiKey: String(e?.apiKey || '').trim().slice(0, 120),
    });
    if (out.length >= MAX_USER_NEWZNAB) break;
  }
  return out;
}

function normalizeExtras(list, primary) {
  const seen = new Set([primary]);
  const out = [];
  for (const e of Array.isArray(list) ? list : []) {
    const provider = String(e?.provider || '').toLowerCase();
    const providerKey = String(e?.providerKey || '').trim();
    if (!PROVIDERS[provider] || provider === 'p2p' || !providerKey || seen.has(provider)) continue;
    seen.add(provider);
    out.push({ provider, providerKey });
    if (out.length >= MAX_EXTRA_PROVIDERS) break;
  }
  return out;
}

/** Primary account first, then the backups: [{ provider, providerKey }]. */
export function accounts(cfg) {
  return [{ provider: cfg.provider, providerKey: cfg.providerKey }, ...(cfg.extraProviders || [])];
}

export function isUsable(cfg) {
  return Boolean(cfg && cfg.provider && (cfg.provider === 'p2p' || cfg.providerKey));
}
