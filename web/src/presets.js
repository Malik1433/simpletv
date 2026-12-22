// One-tap presets for the configure page. Each is a full settings object, so
// picking one gives the same result whatever was set before. Plain data with no
// browser code: server tests check every preset against the server's lists.

const ALL_RES = ['4k', '1080p', '720p', '480p', 'unknown'];
const LOW_Q = ['TeleCine', 'SCR', 'TeleSync', 'CAM'];

export const PRESETS = [
  {
    id: 'hindi',
    label: 'Hindi first',
    hint: 'Hindi audio on top, English next. Line/cam audio hidden.',
    settings: { preferredLang: ['hindi', 'english'], langFirst: true, hideLineAudio: true, resolutions: ALL_RES, excludedQualities: LOW_Q, maxReturnPerQuality: 3, maxSize: 0, disableUncached: false },
  },
  {
    id: 'urdu',
    label: 'Urdu first',
    hint: 'Urdu, then Hindi, then English.',
    settings: { preferredLang: ['urdu', 'hindi', 'english'], langFirst: true, hideLineAudio: true, resolutions: ALL_RES, excludedQualities: LOW_Q, maxReturnPerQuality: 3, maxSize: 0, disableUncached: false },
  },
  {
    id: 'german',
    label: 'German first',
    hint: 'German & Dual Language (DL) on top, English next.',
    settings: { preferredLang: ['german', 'english'], langFirst: true, hideLineAudio: false, resolutions: ALL_RES, excludedQualities: LOW_Q, maxReturnPerQuality: 3, maxSize: 0, disableUncached: false, useStremThruCache: true },
  },
  {
    id: 'instant',
    label: 'Instant only',
    hint: 'Only links that play right away (already cached). Hindi preferred.',
    settings: { preferredLang: ['hindi', 'english'], langFirst: false, hideLineAudio: true, resolutions: ALL_RES, excludedQualities: LOW_Q, maxReturnPerQuality: 3, maxSize: 0, disableUncached: true, useStremThruCache: true },
  },
  {
    id: 'best',
    label: 'Best quality',
    hint: '4K and remuxes first, then HDR and immersive audio.',
    settings: { sortOrder: ['resolution', 'quality', 'cached', 'episode', 'hdr', 'audio'], preferredLang: [], langFirst: false, hideLineAudio: true, resolutions: ['4k', '1080p', '720p'], excludedQualities: [...LOW_Q, 'HDTV', 'TVRip', 'SATRip', 'DVDRip', 'DVD'], maxReturnPerQuality: 5, maxSize: 0, disableUncached: false },
  },
  {
    id: 'saver',
    label: 'Data saver',
    hint: '1080p and below, files up to 4 GB. Good for phones and slow internet.',
    settings: { preferredLang: ['hindi', 'english'], langFirst: true, hideLineAudio: true, resolutions: ['1080p', '720p', '480p'], excludedQualities: [...LOW_Q, 'BluRay REMUX'], maxReturnPerQuality: 2, maxSize: 4, disableUncached: false },
  },
];

export const presetById = (id) => PRESETS.find((p) => p.id === id) || null;

export const FORMATTER_PRESETS = [
  {
    id: 'default',
    label: 'DebridCore',
    nameTemplate: '',
    titleTemplate: '',
  },
  {
    id: 'torrentio',
    label: 'Torrentio',
    nameTemplate: 'DebridCore {provider}{cached}\\n{res}[ {hdr}]',
    titleTemplate: '{title}\\n[👤 {seeders} ][💾 {size}][ ⚙️ {source}]\\n[{langs}]',
  },
  {
    id: 'compact',
    label: 'AIOStreams Compact',
    nameTemplate: '[{provider}{cached}] {res}[ · {hdr}]',
    titleTemplate: '{title}\\n[💾 {size}][ · ⚡ {bitrate}][ · {codec}][ · {audio} {channels}][ · {langs}]',
  },
  {
    id: 'detailed',
    label: 'MediaFusion Detailed',
    nameTemplate: 'DebridCore {res}[ {quality}]',
    titleTemplate: '🎬 {title}\\n[💾 {size}][ | 📡 {bitrate}][ | 🎞️ {codec}][ | 🔊 {audio} {channels}]\\n[🌐 {languages}][ | 🏷️ {group}][ | ⚙️ {source}]',
  },
  {
    id: 'minimal',
    label: 'Minimal',
    nameTemplate: '{res}{cached}',
    titleTemplate: '{title}\\n[{size}][ · {bitrate}][ · {langs}]',
  },
];
