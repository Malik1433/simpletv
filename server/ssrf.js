// Guard for user-supplied URLs (extra Stremio addons): the server must never be
// tricked into calling itself, the LAN or cloud metadata endpoints.
// Rules: https only (http only with ALLOW_HTTP_ADDONS=1), default port, no
// credentials in the URL, the host must resolve only to public addresses, no
// redirects, small responses, short timeout.
import dns from 'node:dns/promises';
import net from 'node:net';
import { traceHttpExecution, recordSourceValidationError, recordSourceParseError } from './source-trace.js';

export class UnsafeUrlError extends Error {
  constructor(message) {
    super(message);
    this.code = 'UNSAFE_URL';
  }
}

function v4ToInt(ip) {
  return ip.split('.').reduce((n, p) => (n << 8) + Number(p), 0) >>> 0;
}

const V4_BLOCKS = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
].map(([base, bits]) => [v4ToInt(base), bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0]);

/** True for loopback, private, link-local, CGNAT, documentation, multicast and reserved addresses. */
export function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const n = v4ToInt(ip);
    return V4_BLOCKS.some(([base, mask]) => (n & mask) >>> 0 === base);
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIp(mapped[1]);
    if (v === '::' || v === '::1') return true;
    return /^(fc|fd|fe[89ab]|ff)/.test(v) || v.startsWith('64:ff9b:') || v.startsWith('2001:db8');
  }
  return true; // not an IP at all: refuse
}

/** Validate the URL shape and that every resolved address is public. Returns the URL object. */
const systemLookup = (h) => dns.lookup(h, { all: true, verbatim: true });
let defaultLookup = systemLookup;
/** Tests only: replace DNS resolution (pass nothing to restore). */
export function _setLookup(fn) {
  defaultLookup = fn || systemLookup;
}

export async function assertPublicUrl(raw, { lookup = defaultLookup } = {}) {
  let url;
  try {
    url = new URL(String(raw));
  } catch {
    throw new UnsafeUrlError('Not a valid URL');
  }
  const httpOk = process.env.ALLOW_HTTP_ADDONS === '1';
  if (url.protocol !== 'https:' && !(httpOk && url.protocol === 'http:')) throw new UnsafeUrlError('Only https:// addon URLs are allowed');
  if (url.username || url.password) throw new UnsafeUrlError('URLs with a user name or password are not allowed');
  if (url.port && url.port !== '443' && !(httpOk && url.port === '80')) throw new UnsafeUrlError('Only the default port is allowed');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (/^localhost$|\.localhost$|\.local$|\.internal$/i.test(host)) throw new UnsafeUrlError('Local host names are not allowed');
  const addrs = net.isIP(host) ? [{ address: host }] : await lookup(host);
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw new UnsafeUrlError('This host points to a private network address');
  return url;
}

const MAX_BYTES = 2 * 1024 * 1024;

/** GET JSON from a user-supplied URL with all the guards on. */
export async function safeFetchJson(raw, { timeout = 4000, lookup } = {}) {
  let url;
  try {
    url = await assertPublicUrl(raw, lookup ? { lookup } : {});
  } catch (err) {
    recordSourceValidationError();
    throw err;
  }
  const text = await traceHttpExecution(async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(url, { redirect: 'manual', signal: ctrl.signal, headers: { accept: 'application/json', 'user-agent': 'SimpleTV/1.0 (+stremio addon)' } });
      if (res.status >= 300 && res.status < 400) throw new UnsafeUrlError('Redirects are not followed');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (Number(res.headers.get('content-length') || 0) > MAX_BYTES) throw new Error('Response too large');
      const bodyText = await res.text();
      if (bodyText.length > MAX_BYTES) throw new Error('Response too large');
      return bodyText;
    } finally {
      clearTimeout(timer);
    }
  });
  try {
    return JSON.parse(text);
  } catch (err) {
    recordSourceParseError();
    throw err;
  }
}
