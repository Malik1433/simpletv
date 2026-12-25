// Phase 0d: stored configs over HTTP, invite-only mode, health and metrics.
process.env.DB_PATH = ':memory:';
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { encodeConfig } from './config.js';
import { mockFetch, quiet, hash } from './test/fetch-mock.js';

const realFetch = globalThis.fetch;
let server;
let base;
before(async () => {
  const { app } = await import('./index.js');
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
afterEach(() => {
  delete process.env.ACCESS_CODE;
  delete process.env.ALLOW_LEGACY_CONFIG;
});

const call = (method, path, body, headers = {}) =>
  realFetch(base + path, {
    method,
    redirect: 'manual',
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const KEY = 'tb-secret-key-0d-9876';
const settings = { provider: 'torbox', providerKey: KEY, resolutions: ['4k', '1080p'], preferredLang: ['hindi'] };

test('create a stored config: the install URL carries an id plus encrypted settings, never the key', async () => {
  const res = await call('POST', '/api/config', { config: settings, editPassword: 'family123' });
  assert.equal(res.status, 201);
  const { id, token, manifestUrl } = await res.json();
  assert.match(id, /^c_[A-Za-z0-9_-]{22}$/);
  assert.ok(token.startsWith(`${id}.`));
  assert.equal(manifestUrl, `${base}/${token}/manifest.json`);
  assert.ok(!manifestUrl.includes(KEY));
  assert.ok(!Buffer.from(token.split('.').pop(), 'base64url').toString('latin1').includes(KEY), 'settings are encrypted');
  const m = await (await call('GET', `/${id}/manifest.json`)).json();
  assert.equal(m.behaviorHints.configurationRequired, false);
  // Unknown ids look like an unconfigured addon.
  const unknown = await (await call('GET', '/c_AAAAAAAAAAAAAAAAAAAAAA/manifest.json')).json();
  assert.equal(unknown.behaviorHints.configurationRequired, true);
});

test('stream links from a stored config never contain the debrid key', async (t) => {
  quiet(t);
  const { id } = await (await call('POST', '/api/config', { config: settings })).json();
  const mock = mockFetch([
    [/cinemeta/, () => ({ meta: { name: 'Key Test' } })],
    [/torrentio.*tt9400001/, () => ({ streams: [{ infoHash: hash('a'), title: 'x\n👤 5 💾 1 GB', behaviorHints: { filename: 'Key.Test.2024.1080p.mkv' } }] })],
    [/checkcached/, () => ({ data: [] })],
  ]);
  t.after(() => mock.restore());
  const { streams } = await (await call('GET', `/${id}/stream/movie/tt9400001.json`)).json();
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, `${base}/resolve/${id}/${hash('a')}?id=tt9400001`);
  assert.ok(!JSON.stringify(streams).includes(KEY));
});

test('edit with the password: key comes back masked and is kept when unchanged', async () => {
  const { id } = await (await call('POST', '/api/config', { config: settings, editPassword: 'family123' })).json();
  assert.equal((await call('POST', `/api/config/${id}/read`, { editPassword: 'wrong-pass' })).status, 403);
  const read = await (await call('POST', `/api/config/${id}/read`, { editPassword: 'family123' })).json();
  assert.equal(read.config.providerKey, '••••••••9876');
  assert.deepEqual(read.config.resolutions, ['4k', '1080p']);

  const upd = await call('PUT', `/api/config/${id}`, { editPassword: 'family123', config: { ...read.config, resolutions: ['1080p'] } });
  assert.equal(upd.status, 200);
  const again = await (await call('POST', `/api/config/${id}/read`, { editPassword: 'family123' })).json();
  assert.deepEqual(again.config.resolutions, ['1080p']);
  assert.equal(again.config.providerKey, '••••••••9876', 'the stored key survived the masked update');
});

test('a config without an edit password cannot be edited; revoke kills the install URL', async () => {
  const noPw = await (await call('POST', '/api/config', { config: settings })).json();
  const r = await call('POST', `/api/config/${noPw.id}/read`, { editPassword: 'anything1' });
  assert.equal(r.status, 403);
  assert.match((await r.json()).error, /no edit password/);

  const { id } = await (await call('POST', '/api/config', { config: settings, editPassword: 'family123' })).json();
  assert.equal((await call('DELETE', `/api/config/${id}`, { editPassword: 'family123' })).status, 204);
  const m = await (await call('GET', `/${id}/manifest.json`)).json();
  assert.equal(m.behaviorHints.configurationRequired, true);
  assert.equal((await call('GET', `/resolve/${id}/${hash('a')}`)).status, 400);
});

test('validation errors', async () => {
  assert.equal((await call('POST', '/api/config', { config: { provider: 'torbox' } })).status, 400);
  assert.equal((await call('POST', '/api/config', { config: settings, editPassword: '123' })).status, 400);
  const bad = await realFetch(`${base}/api/config`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{nope' });
  assert.equal(bad.status, 400);
});

test('invite-only mode: access code needed, legacy links refused by default', async () => {
  process.env.ACCESS_CODE = 'family-2026, friends-2026';
  const info = await (await call('GET', '/api/info')).json();
  assert.deepEqual({ a: info.accessCodeRequired, l: info.legacyConfigAllowed }, { a: true, l: false });
  assert.equal((await call('POST', '/api/config', { config: settings })).status, 403);
  assert.equal((await call('POST', '/api/config', { config: settings, accessCode: 'nope' })).status, 403);
  assert.equal((await call('POST', '/api/config', { config: settings, accessCode: 'friends-2026' })).status, 201);

  const legacy = encodeConfig(settings);
  const m = await (await call('GET', `/${legacy}/manifest.json`)).json();
  assert.equal(m.behaviorHints.configurationRequired, true);
  process.env.ALLOW_LEGACY_CONFIG = 'true';
  const m2 = await (await call('GET', `/${legacy}/manifest.json`)).json();
  assert.equal(m2.behaviorHints.configurationRequired, false, 'ALLOW_LEGACY_CONFIG keeps old links working');
});

test('health and metrics', async () => {
  const h = await (await call('GET', '/health')).json();
  assert.equal(h.ok, true);
  assert.equal(h.db, 'ok');
  assert.ok(typeof h.version === 'string');
  const m = await (await call('GET', '/metrics')).json();
  assert.ok(m.counters['config.created'] >= 1);
  assert.ok('stream' in m.latencyMs);
  process.env.ACCESS_CODE = 'family-2026';
  assert.equal((await call('GET', '/metrics')).status, 403);
  assert.equal((await call('GET', '/metrics?code=family-2026')).status, 200);
});

test('an install keeps working after the server loses its database row (free hosting restarts)', async (t) => {
  quiet(t);
  const { token, id } = await (await call('POST', '/api/config', { config: settings, editPassword: 'family123' })).json();
  const { getDb } = await import('./db.js');
  getDb().raw.prepare('DELETE FROM configs WHERE id = ?').run(id);
  const m = await (await call('GET', `/${token}/manifest.json`)).json();
  assert.equal(m.behaviorHints.configurationRequired, false, 'settings read from the link itself');
  const read = await call('POST', `/api/config/${token}/read`, { editPassword: 'family123' });
  assert.equal(read.status, 200, 'edit still works with the full link');
  const bare = await (await call('GET', `/${id}/manifest.json`)).json();
  assert.equal(bare.behaviorHints.configurationRequired, true, 'a bare id needs the database');
  const tampered = token.slice(0, -2) + (token.endsWith('A') ? 'BB' : 'AA');
  const bad = await (await call('GET', `/${tampered}/manifest.json`)).json();
  assert.equal(bad.behaviorHints.configurationRequired, true, 'tampered link is refused');
});

test('a revoked install stays revoked even though the link carries its settings', async () => {
  const ip = { 'x-forwarded-for': '203.0.113.77' }; // own rate-limit bucket
  const { token } = await (await call('POST', '/api/config', { config: settings, editPassword: 'family123' }, ip)).json();
  assert.equal((await call('DELETE', `/api/config/${token}`, { editPassword: 'family123' }, ip)).status, 204);
  const m = await (await call('GET', `/${token}/manifest.json`)).json();
  assert.equal(m.behaviorHints.configurationRequired, true);
});

test('proxyPassword is masked on read, preserved when masked, and cleared when explicitly empty', async () => {
  const ip = { 'x-real-ip': '203.0.113.88' };
  const withProxy = { ...settings, proxyType: 'mediaflow', proxyUrl: 'https://mfp.example.com', proxyPassword: 'super-secret-proxy-9999' };
  const { id } = await (await call('POST', '/api/config', { config: withProxy, editPassword: 'family123' }, ip)).json();
  const read = await (await call('POST', `/api/config/${id}/read`, { editPassword: 'family123' }, ip)).json();
  assert.equal(read.config.proxyPassword, '••••••••9999');

  const updKeep = await call('PUT', `/api/config/${id}`, { editPassword: 'family123', config: read.config }, ip);
  assert.equal(updKeep.status, 200);
  const afterKeep = await (await call('POST', `/api/config/${id}/read`, { editPassword: 'family123' }, ip)).json();
  assert.equal(afterKeep.config.proxyPassword, '••••••••9999');

  const updClear = await call('PUT', `/api/config/${id}`, { editPassword: 'family123', config: { ...read.config, proxyPassword: '' } }, ip);
  assert.equal(updClear.status, 200);
  const afterClear = await (await call('POST', `/api/config/${id}/read`, { editPassword: 'family123' }, ip)).json();
  assert.equal(afterClear.config.proxyPassword, '');
});

test('security headers are set and wildcard CORS is scoped to Stremio/health routes', async () => {
  const apiRes = await call('GET', '/api/info', undefined, { origin: 'https://evil.example' });
  assert.equal(apiRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(apiRes.headers.get('x-frame-options'), 'DENY');
  assert.equal(apiRes.headers.get('referrer-policy'), 'no-referrer');
  assert.match(apiRes.headers.get('content-security-policy') || '', /script-src 'self'/);
  assert.notEqual(apiRes.headers.get('access-control-allow-origin'), '*');

  const manifestRes = await call('GET', '/manifest.json', undefined, { origin: 'https://web.stremio.com' });
  assert.equal(manifestRes.headers.get('access-control-allow-origin'), '*');
});

test('GDPR export and password-confirmed account deletion over HTTP', async () => {
  const ip = { 'x-real-ip': '203.0.113.91' };
  assert.equal((await call('GET', '/api/account/export', undefined, ip)).status, 401);

  const email = `gdpr_http_${Date.now()}@example.com`;
  const reg = await call('POST', '/api/auth/register', { email, password: 'strongpass123' }, ip);
  assert.equal(reg.status, 201);
  const cookie = (reg.headers.get('set-cookie') || '').split(';')[0];
  const authHeaders = { ...ip, cookie };

  const exp = await call('GET', '/api/account/export', undefined, authHeaders);
  assert.equal(exp.status, 200);
  assert.match(exp.headers.get('content-disposition') || '', /attachment/);
  const exported = await exp.json();
  assert.equal(exported.user.email, email);
  assert.equal('passwordHash' in exported.user, false);

  assert.equal((await call('DELETE', '/api/account', { password: 'wrong' }, authHeaders)).status, 401);
  assert.equal((await call('DELETE', '/api/account', { password: 'strongpass123' }, authHeaders)).status, 204);
  const meAfter = await (await call('GET', '/api/auth/me', undefined, authHeaders)).json();
  assert.equal(meAfter.user, null);
});

test('admin NOWPayments settings encrypt keys, flip billingEnabled, and gate webhook by HMAC-SHA512', async (t) => {
  const crypto = await import('node:crypto');
  const prevSecret = process.env.ADMIN_SECRET;
  process.env.ADMIN_SECRET = 'test-admin-secret-np';
  t.after(() => {
    if (prevSecret === undefined) delete process.env.ADMIN_SECRET;
    else process.env.ADMIN_SECRET = prevSecret;
  });

  const ip = { 'x-real-ip': '203.0.113.95' };
  const adminHeaders = { ...ip, 'x-admin-secret': 'test-admin-secret-np' };

  assert.equal((await call('PUT', '/api/admin/payments/nowpayments', { apiKey: 'k', ipnSecret: 's' }, ip)).status, 403);

  const saved = await call('PUT', '/api/admin/payments/nowpayments', {
    apiKey: 'NP_LIVE_KEY_9999',
    ipnSecret: 'NP_IPN_SEC_8888',
    sandbox: false,
  }, adminHeaders);
  assert.equal(saved.status, 200);
  const savedJson = await saved.json();
  assert.equal(savedJson.nowpayments.configured, true);
  assert.equal(savedJson.nowpayments.apiKeyMasked, '••••••••9999');
  assert.equal(savedJson.nowpayments.ipnSecretMasked, '••••••••8888');

  const plans = await (await call('GET', '/api/billing/plans', undefined, ip)).json();
  assert.equal(plans.billingEnabled, true);
  assert.equal(plans.gateways.nowpayments, true);

  // Bad signature rejected
  assert.equal((await call('POST', '/api/billing/nowpayments/webhook', { payment_status: 'waiting' }, ip)).status, 400);

  // Valid HMAC-SHA512 signature accepted (non-final status ignored cleanly)
  const payload = { payment_status: 'waiting', payment_id: 'np_route_1', order_id: 'dc:u_missing:yearly:abc' };
  const sorted = JSON.stringify(Object.fromEntries(Object.keys(payload).sort().map((k) => [k, payload[k]])));
  const sig = crypto.createHmac('sha512', 'NP_IPN_SEC_8888').update(sorted).digest('hex');
  const wh = await call('POST', '/api/billing/nowpayments/webhook', payload, { ...ip, 'x-nowpayments-sig': sig });
  assert.equal(wh.status, 200);
  assert.equal((await wh.json()).ignored, true);

  // Clear disables gateway again
  const cleared = await call('PUT', '/api/admin/payments/nowpayments', { clear: true }, adminHeaders);
  assert.equal(cleared.status, 200);
  const plansAfter = await (await call('GET', '/api/billing/plans', undefined, ip)).json();
  assert.equal(plansAfter.billingEnabled, false);
  assert.equal(plansAfter.gateways.nowpayments, false);
});
