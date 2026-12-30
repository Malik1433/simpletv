// Tiny fetch helper with timeout + in-memory TTL cache.
import { traceHttpExecution, noteSourceCacheHit, awaitCoalesced } from './source-trace.js';

const cache = new Map();
const inFlight = new Map();

export function clearHttpCache() {
  cache.clear();
  inFlight.clear();
}

export function hasCached(url) {
  const hit = cache.get(url);
  return Boolean(hit && hit.exp > Date.now());
}

function parseRetryAfterMs(header) {
  if (!header) return 0;
  const raw = String(header).trim();
  if (/^\d+(?:\.\d+)?$/.test(raw)) return Math.max(0, Math.round(Number(raw) * 1000));
  const at = Date.parse(raw);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : 0;
}

export async function fetchJson(url, { timeout = 8000, ttl = 0, headers = {}, method = 'GET', body } = {}) {
  const key = method === 'GET' && ttl ? url : null;
  if (key) {
    const hit = cache.get(key);
    if (hit && hit.exp > Date.now()) {
      noteSourceCacheHit(0);
      return hit.value;
    }
    if (inFlight.has(key)) return awaitCoalesced(inFlight.get(key));
  }
  const run = traceHttpExecution(async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(url, {
        method,
        body,
        headers: { 'user-agent': 'SimpleTV/1.0 (+stremio addon)', accept: 'application/json', ...headers },
        signal: ctrl.signal,
      });
      const text = await res.text();
      let data;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { raw: text };
      }
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} for ${url.split('?')[0]}`);
        err.status = res.status;
        err.data = data;
        const retryAfterMs = parseRetryAfterMs(res.headers?.get?.('retry-after'));
        if (retryAfterMs > 0) err.retryAfterMs = retryAfterMs;
        throw err;
      }
      if (key) {
        cache.set(key, { value: data, exp: Date.now() + ttl });
        if (cache.size > 2000) cache.delete(cache.keys().next().value);
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  });
  if (!key) return run;
  inFlight.set(key, run);
  try {
    return await run;
  } finally {
    inFlight.delete(key);
  }
}

export function memo(ttl, fn, cacheIf = () => true) {
  const store = new Map();
  const pending = new Map();
  const wrapped = async (...args) => {
    const key = JSON.stringify(args);
    const hit = store.get(key);
    if (hit && hit.exp > Date.now()) {
      noteSourceCacheHit(0);
      return hit.value;
    }
    if (pending.has(key)) return awaitCoalesced(pending.get(key));
    const task = Promise.resolve().then(() => fn(...args)).then(value => {
      if (cacheIf(value)) store.set(key, { value, exp: Date.now() + ttl });
      if (store.size > 1000) store.delete(store.keys().next().value);
      return value;
    }).finally(() => pending.delete(key));
    pending.set(key, task);
    return task;
  };
  wrapped.clear = () => {
    store.clear();
    pending.clear();
  };
  return wrapped;
}
