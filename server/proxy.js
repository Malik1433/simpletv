// Optional stream proxy URL wrapping for multi-IP protection (MediaFlow Proxy / StremThru Proxy).

import { safeHttpUrl } from './config.js';

export function wrapProxyUrl(directUrl, cfg) {
  if (!directUrl || !cfg?.proxyType || !cfg?.proxyUrl) return directUrl;
  const base = safeHttpUrl(cfg.proxyUrl);
  if (!base) return directUrl;
  if (cfg.proxyType === 'mediaflow') {
    const pwd = cfg.proxyPassword ? `&api_password=${encodeURIComponent(cfg.proxyPassword)}` : '';
    return `${base}/proxy/stream?d=${encodeURIComponent(directUrl)}${pwd}`;
  }
  if (cfg.proxyType === 'stremthru') {
    const tok = cfg.proxyPassword ? `&token=${encodeURIComponent(cfg.proxyPassword)}` : '';
    return `${base}/v0/proxy?url=${encodeURIComponent(directUrl)}${tok}`;
  }
  return directUrl;
}
