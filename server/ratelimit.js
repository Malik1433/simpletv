// Token buckets for rate limits: per viewer IP on our routes, per debrid key upstream.

export class RateLimitError extends Error {
  constructor(message, retryAfterMs) {
    super(message);
    this.code = 'RATE_LIMITED';
    this.status = 429;
    this.retryAfterMs = retryAfterMs;
  }
}

/**
 * A set of token buckets keyed by string.
 * capacity: burst size; perMs: time to refill the whole bucket.
 */
export function createLimiter({ capacity, perMs, maxKeys = 10_000, now = () => Date.now() }) {
  const buckets = new Map();
  const rate = capacity / perMs;
  function bucket(key) {
    const t = now();
    let b = buckets.get(key);
    if (!b) {
      if (buckets.size >= maxKeys) buckets.delete(buckets.keys().next().value);
      b = { tokens: capacity, at: t };
      buckets.set(key, b);
    } else {
      b.tokens = Math.min(capacity, b.tokens + (t - b.at) * rate);
      b.at = t;
    }
    return b;
  }
  return {
    /** Take tokens now if possible. Returns { ok, retryAfterMs }. */
    take(key, cost = 1) {
      const b = bucket(key);
      if (b.tokens >= cost) {
        b.tokens -= cost;
        return { ok: true, retryAfterMs: 0 };
      }
      return { ok: false, retryAfterMs: Math.ceil((cost - b.tokens) / rate) };
    },
    /** Wait up to maxWaitMs for tokens, else throw RateLimitError. */
    async acquire(key, { cost = 1, maxWaitMs = 0, message = 'Rate limit reached' } = {}) {
      const r = this.take(key, cost);
      if (r.ok) return;
      if (r.retryAfterMs > maxWaitMs) throw new RateLimitError(message, r.retryAfterMs);
      await new Promise((res) => setTimeout(res, r.retryAfterMs));
      return this.acquire(key, { cost, maxWaitMs: maxWaitMs - r.retryAfterMs, message });
    },
    reset: () => buckets.clear(),
  };
}

/** A circuit breaker per key: open() it on an upstream 429, check isOpen() before calling. */
export function createBreaker({ now = () => Date.now() } = {}) {
  const until = new Map();
  return {
    open(key, ms) {
      until.set(key, now() + ms);
    },
    isOpen(key) {
      const t = until.get(key);
      if (!t) return false;
      if (t <= now()) {
        until.delete(key);
        return false;
      }
      return true;
    },
    retryAfterMs: (key) => Math.max(0, (until.get(key) || 0) - now()),
  };
}

function isLoopback(addr) {
  const a = String(addr || '').trim();
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

export function getClientIp(req) {
  const remote = req.socket?.remoteAddress || '';
  const raw = isLoopback(remote)
    ? String(req.headers['cf-connecting-ip'] || req.headers['x-real-ip'] || req.ip || remote)
    : String(req.ip || remote);
  return raw.split(',')[0].trim().replace(/^::ffff:/, '');
}

/** Express middleware: limit requests per client IP for one route group. */
export function ipLimit({ capacity, perMs, name }) {
  const limiter = createLimiter({ capacity, perMs });
  return (req, res, next) => {
    const ip = getClientIp(req);
    const r = limiter.take(`${name}:${ip}`);
    if (r.ok) return next();
    res.set('retry-after', String(Math.ceil(r.retryAfterMs / 1000)));
    res.status(429).type('text').send('Too many requests, slow down.');
  };
}
