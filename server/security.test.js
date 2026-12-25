import { accountTag } from './account-tag.js';
// Phase 0d: encrypted configs, log redaction, rate limits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { encrypt, decrypt, newId, hashPassword, verifyPassword, maskKey, serverKey, _resetServerKeyCache, ID_RE } from './secure-config.js';
import { redact } from './log.js';
import { createLimiter, createBreaker, RateLimitError } from './ratelimit.js';
import { getProvider, checkStremThruCache, _torboxLimits } from './debrid.js';
import { mockFetch, reply, hash } from './test/fetch-mock.js';

test('ids are random 128-bit url-safe tokens', () => {
  const ids = new Set(Array.from({ length: 200 }, newId));
  assert.equal(ids.size, 200);
  for (const id of ids) assert.match(id, ID_RE);
});

test('AES-256-GCM round trip, bound to the id, and tamper-evident', () => {
  const key = crypto.randomBytes(32);
  const id = newId();
  const blob = encrypt({ providerKey: 'secret-key-123' }, id, key);
  assert.ok(!blob.includes('secret-key-123'));
  assert.deepEqual(decrypt(blob, id, key), { providerKey: 'secret-key-123' });
  assert.throws(() => decrypt(blob, newId(), key), 'another id cannot open it');
  assert.throws(() => decrypt(blob, id, crypto.randomBytes(32)), 'another server key cannot open it');
  const parts = blob.split('.');
  parts[3] = Buffer.from('x' + Buffer.from(parts[3], 'base64url').toString('latin1')).toString('base64url');
  assert.throws(() => decrypt(parts.join('.'), id, key), 'tampering is detected');
});

test('edit passwords are salted scrypt hashes', () => {
  const a = hashPassword('hunter22');
  assert.notEqual(a, hashPassword('hunter22'));
  assert.equal(verifyPassword('hunter22', a), true);
  assert.equal(verifyPassword('hunter23', a), false);
  assert.equal(verifyPassword('', a), false);
  assert.equal(verifyPassword('x', null), false);
});

test('maskKey shows only the last 4 characters', () => {
  assert.equal(maskKey('21699842-abcd-wxyz'), '••••••••wxyz');
  assert.equal(maskKey('abc'), '••••••••');
  assert.equal(maskKey(''), '');
});

test('redact removes keys, tokens, legacy configs and full config ids from logs', () => {
  const legacy = Buffer.from(JSON.stringify({ provider: 'torbox', providerKey: 'abcdef123456' })).toString('base64url');
  const line = redact(`GET /${legacy}/stream x?token=abc123&file_id=1 Bearer zzz.yyy apikey=QQQ /c_ABCDefghijklmnopqrstuv/manifest.json`);
  assert.ok(!line.includes('abc123'));
  assert.ok(!line.includes('zzz.yyy'));
  assert.ok(!line.includes('QQQ'));
  assert.ok(!line.includes(legacy));
  assert.ok(!line.includes('c_ABCDefghijklmnopqrstuv'));
  assert.ok(line.includes('c_ABCD…'));
  assert.ok(line.includes('file_id=1'));
  assert.equal(redact(new Error('HTTP 500 for https://x/?apikey=K')), 'HTTP 500 for https://x/?apikey=[redacted]');
});

test('token bucket: burst, refill, retry-after', async () => {
  let now = 0;
  const l = createLimiter({ capacity: 2, perMs: 1000, now: () => now });
  assert.equal(l.take('k').ok, true);
  assert.equal(l.take('k').ok, true);
  const r = l.take('k');
  assert.equal(r.ok, false);
  assert.equal(r.retryAfterMs, 500);
  assert.equal(l.take('other').ok, true, 'keys are independent');
  now = 500;
  assert.equal(l.take('k').ok, true);
  await assert.rejects(l.acquire('k', { maxWaitMs: 10, message: 'slow' }), (e) => e instanceof RateLimitError && e.status === 429);
});

test('circuit breaker opens and closes with time', () => {
  let now = 0;
  const b = createBreaker({ now: () => now });
  assert.equal(b.isOpen('k'), false);
  b.open('k', 1000);
  assert.equal(b.isOpen('k'), true);
  assert.equal(b.retryAfterMs('k'), 1000);
  now = 1000;
  assert.equal(b.isOpen('k'), false);
});

test('TorBox: a 429 opens the breaker, later calls fail fast without hitting TorBox', async (t) => {
  const mock = mockFetch([[/torrents\/mylist/, () => reply(429, { detail: 'slow down' })]]);
  t.after(() => mock.restore());
  const tb = getProvider('torbox', 'tb-key-429-breaker');
  await assert.rejects(tb.resolve(hash('a'), {}), (e) => e.status === 429);
  const calls = mock.calls.length;
  await assert.rejects(tb.resolve(hash('a'), {}), (e) => e.code === 'RATE_LIMITED');
  assert.equal(mock.calls.length, calls, 'no new TorBox request while the breaker is open');
  const cached = await tb.checkCached([hash('b')]);
  assert.equal(cached.get(hash('b')), null, 'cache check degrades to unknown');
});

test('TorBox: adding uncached torrents stops at the hourly budget', async (t) => {
  const key = 'tb-key-hourly-adds';
  const tag = accountTag('torbox', key);
  for (let i = 0; i < 50; i++) _torboxLimits.tbAddLimiter.take(tag);
  const mock = mockFetch([[/torrents\/mylist\?bypass_cache=false/, () => ({ data: [] })]]);
  t.after(() => mock.restore());
  await assert.rejects(getProvider('torbox', key).resolve(hash('c'), {}), (e) => e.code === 'RATE_LIMITED' && /60 per hour/.test(e.message));
  assert.equal(mock.urls(/createtorrent/).length, 0);
});

test('redact removes api_password query parameter while keeping non-secret params', () => {
  const line = redact('https://mfp.example/proxy/stream?d=https%3A%2F%2Fcdn.test&api_password=secret123&mode=fast');
  assert.ok(!line.includes('secret123'));
  assert.ok(line.includes('api_password=[redacted]'));
  assert.ok(line.includes('mode=fast'));
});

test('checkStremThruCache never forwards a user debrid API key', async (t) => {
  const prevUrl = process.env.STREMTHRU_URL;
  const prevAuth = process.env.STREMTHRU_AUTH;
  delete process.env.STREMTHRU_URL;
  delete process.env.STREMTHRU_AUTH;
  const h = hash('a');
  const mock = mockFetch([[/stremthru\.13377001\.xyz/, () => ({ data: { items: [{ hash: h, status: 'cached' }] } })]]);
  t.after(() => {
    mock.restore();
    if (prevUrl !== undefined) process.env.STREMTHRU_URL = prevUrl;
    if (prevAuth !== undefined) process.env.STREMTHRU_AUTH = prevAuth;
  });

  const out = await checkStremThruCache('realdebrid', [h], 'my-real-key');
  assert.equal(out.get(h), true);
  assert.equal(mock.calls.length, 1);
  const call = mock.calls[0];
  assert.ok(!call.url.includes('my-real-key'));
  const headers = call.init?.headers || {};
  assert.equal(headers['X-StremThru-Store-Authorization'], undefined);
  assert.ok(!JSON.stringify(headers).includes('my-real-key'));
});

test('serverKey supports exact 32-byte base64: CONFIG_SECRET and rejects invalid length', (t) => {
  const prev = process.env.CONFIG_SECRET;
  t.after(() => {
    if (prev === undefined) delete process.env.CONFIG_SECRET;
    else process.env.CONFIG_SECRET = prev;
    _resetServerKeyCache();
  });

  const rawKey = crypto.randomBytes(32);
  process.env.CONFIG_SECRET = `base64:${rawKey.toString('base64')}`;
  _resetServerKeyCache();
  assert.deepEqual(serverKey(), rawKey);

  process.env.CONFIG_SECRET = `base64:${crypto.randomBytes(16).toString('base64')}`;
  _resetServerKeyCache();
  assert.throws(() => serverKey(), /32 bytes/);
});
