import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { openDb } from './db.js';
import {
  PLANS, isSubscriptionActive, registerUser, loginUser, rotateApiKey,
  verifyApiKey, redeemInvite, adminGrant, adminCreateInvite,
  verifyStripeSignature, getSessionUser,
  exportUserData, deleteUserAccount, pruneAuthData,
  checkoutCapabilities, createCheckout,
  adminSaveNowPayments, getNowPaymentsPublicStatus,
  verifyNowPaymentsSignature, handleNowPaymentsWebhook,
  handleStripeWebhook, handleLemonWebhook,
} from './billing.js';

// Note: billing.js uses getDb(); set DB_PATH=:memory: for isolated test runs.
process.env.DB_PATH = ':memory:';

test('PLANS exposes monthly, yearly, and lifetime', () => {
  assert.equal(PLANS.monthly.priceCents, 299);
  assert.equal(PLANS.yearly.priceCents, 999);
  assert.equal(PLANS.lifetime.days, null);
});

test('register, login, rotate API key, and redeem invite', () => {
  const email = `user_${Date.now()}@example.com`;
  const reg = registerUser(email, 'strongpass123');
  assert.ok(reg.user.id.startsWith('u_'));
  assert.ok(reg.apiKey.startsWith('dc_live_'));

  const before = verifyApiKey(reg.apiKey);
  assert.equal(before.valid, true);
  assert.equal(before.active, false);

  const inv = adminCreateInvite({ plan: 'yearly', days: 365, maxUses: 1 });
  const sub = redeemInvite(reg.user.id, inv.code);
  assert.equal(sub.active, true);
  assert.equal(sub.plan, 'yearly');

  const after = verifyApiKey(reg.apiKey);
  assert.equal(after.active, true);

  const newKey = rotateApiKey(reg.user.id);
  assert.notEqual(newKey, reg.apiKey);
  assert.equal(verifyApiKey(reg.apiKey).valid, false);
  assert.equal(verifyApiKey(newKey).active, true);

  const logged = loginUser(email, 'strongpass123');
  assert.equal(logged.user.id, reg.user.id);
});

test('adminGrant activates lifetime and revokes expired', () => {
  const email = `admin_${Date.now()}@example.com`;
  const reg = registerUser(email, 'strongpass123');
  const life = adminGrant({ email, plan: 'lifetime', status: 'active' });
  assert.equal(life.active, true);
  assert.equal(life.expiresAt, null);

  const expired = adminGrant({ email, plan: 'monthly', status: 'expired' });
  assert.equal(expired.active, false);
  assert.equal(isSubscriptionActive(expired), false);
});

test('Stripe and LemonSqueezy webhooks verify HMAC signatures and are idempotent', () => {
  const email = `pay_${Date.now()}@example.com`;
  const reg = registerUser(email, 'strongpass123');

  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_123';
  const stripePayload = JSON.stringify({
    id: `evt_${Date.now()}`,
    type: 'checkout.session.completed',
    data: { object: { client_reference_id: reg.user.id, metadata: { userId: reg.user.id, plan: 'yearly' } } },
  });
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', 'whsec_test_123').update(`${ts}.${stripePayload}`).digest('hex');
  const r1 = handleStripeWebhook(stripePayload, `t=${ts},v1=${sig}`);
  assert.equal(r1.ok, true);
  const r2 = handleStripeWebhook(stripePayload, `t=${ts},v1=${sig}`);
  assert.equal(r2.duplicate, true);
  assert.equal(verifyApiKey(reg.apiKey).active, true);

  process.env.LEMONSQUEEZY_WEBHOOK_SECRET = 'ls_secret_123';
  const lsPayload = JSON.stringify({
    meta: { event_name: 'order_created', custom_data: { user_id: reg.user.id, plan: 'lifetime' } },
    data: { id: 'ord_1', attributes: { updated_at: '2026-12-21T00:00:00Z' } },
  });
  const lsSig = crypto.createHmac('sha256', 'ls_secret_123').update(lsPayload).digest('hex');
  assert.equal(handleLemonWebhook(lsPayload, lsSig).ok, true);
  assert.equal(verifyApiKey(reg.apiKey).plan, 'lifetime');
  openDb(':memory:');
});

test('verifyStripeSignature rejects stale timestamps and accepts rotated v1 signatures', () => {
  const secret = 'whsec_rotate_123';
  const body = '{"id":"evt_rot"}';
  const now = 1_700_000_000;
  const sig = (ts) => crypto.createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');

  assert.equal(verifyStripeSignature(body, `t=${now - 301},v1=${sig(now - 301)}`, secret, { nowSec: now }), false);
  assert.equal(verifyStripeSignature(body, `t=${now + 301},v1=${sig(now + 301)}`, secret, { nowSec: now }), false);
  assert.equal(verifyStripeSignature(body, `t=${now},v1=deadbeef,v1=${sig(now)}`, secret, { nowSec: now }), true);
  assert.equal(verifyStripeSignature(body, `t=${now},v1=deadbeef,v1=cafebabe`, secret, { nowSec: now }), false);
});

test('getSessionUser handles malformed percent-encoded cookies without throwing', () => {
  assert.equal(getSessionUser({ headers: { cookie: 'dc_session=%E0%A4%A' } }), null);
});

test('exportUserData omits secrets, deleteUserAccount removes user data, and pruneAuthData clears expired rows', async () => {
  const { getDb } = await import('./db.js');
  const db = getDb();
  const email = `gdpr_${Date.now()}@example.com`;
  const reg = registerUser(email, 'strongpass123');
  const now = Date.now();
  db.sessions.create('expired_tok_hash', reg.user.id, now - 1000, now - 5000);
  db.sessions.create('active_tok_hash', reg.user.id, now + 60_000, now);
  db.paymentEvents.recordOnce(`evt_old_${now}`, 'stripe', reg.user.id, { secret: true }, now - 200 * 86_400_000);
  db.paymentEvents.recordOnce(`evt_new_${now}`, 'stripe', reg.user.id, { secret: false }, now);

  const exported = exportUserData(reg.user.id);
  const dump = JSON.stringify(exported);
  assert.equal(exported.user.email, email);
  assert.ok(!dump.includes('passwordHash'));
  assert.ok(!dump.includes(reg.apiKey));
  assert.equal(exported.apiKeys.length, 1);
  assert.equal(exported.paymentEvents.length, 2);

  const pruned = pruneAuthData({ now, paymentRetentionDays: 180 });
  assert.ok(pruned.sessionsRemoved >= 1);
  assert.ok(pruned.eventsRemoved >= 1);
  assert.equal(db.sessions.get('expired_tok_hash', now), null);
  assert.ok(db.sessions.get('active_tok_hash', now));

  assert.throws(() => deleteUserAccount(reg.user.id, 'wrongpass'), /Current password/);
  assert.deepEqual(deleteUserAccount(reg.user.id, 'strongpass123'), { deleted: true });
  assert.equal(db.users.getById(reg.user.id), null);
  assert.equal(verifyApiKey(reg.apiKey).valid, false);
  const evtRow = db.raw.prepare('SELECT user_id, payload FROM payment_events WHERE event_id = ?').get(`evt_new_${now}`);
  assert.equal(evtRow.user_id, null);
  assert.equal(evtRow.payload, null);
});

test('NOWPayments encrypted admin settings, checkout invoice, HMAC-SHA512 verification, and idempotent webhook', async (t) => {
  const { getDb } = await import('./db.js');
  const db = getDb();
  const realFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
    adminSaveNowPayments({ clear: true });
  });

  // Save keys via admin helper -> encrypted at rest, masked on read
  const saved = adminSaveNowPayments(
    { apiKey: 'np_test_apikey_1234', ipnSecret: 'np_test_ipn_5678', sandbox: true },
    'https://addon.example.com',
  );
  assert.equal(saved.configured, true);
  assert.equal(saved.source, 'admin');
  assert.equal(saved.sandbox, true);
  assert.equal(saved.apiKeyMasked, '••••••••1234');
  assert.equal(saved.ipnSecretMasked, '••••••••5678');
  assert.equal(saved.webhookUrl, 'https://addon.example.com/api/billing/nowpayments/webhook');
  assert.equal(checkoutCapabilities().nowpayments, true);

  const row = db.settings.get('nowpayments');
  assert.ok(row?.blob && !row.blob.includes('np_test_apikey_1234') && !row.blob.includes('np_test_ipn_5678'));

  // Masked save preserves existing secrets
  const kept = adminSaveNowPayments({ apiKey: '••••••••1234', ipnSecret: '••••••••5678', sandbox: false });
  assert.equal(kept.configured, true);
  assert.equal(kept.sandbox, false);
  assert.equal(getNowPaymentsPublicStatus().apiKeyMasked, '••••••••1234');

  // Checkout creates invoice with x-api-key and expected USD price
  const email = `crypto_${Date.now()}@example.com`;
  const reg = registerUser(email, 'strongpass123');
  let sentCall = null;
  globalThis.fetch = async (url, init) => {
    sentCall = { url: String(url), init, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ invoice_url: 'https://nowpayments.io/payment/?iid=999' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const co = await createCheckout({
    user: { id: reg.user.id, email },
    planId: 'yearly',
    gateway: 'nowpayments',
    origin: 'https://addon.example.com',
  });
  assert.equal(co.gateway, 'nowpayments');
  assert.equal(co.url, 'https://nowpayments.io/payment/?iid=999');
  assert.equal(sentCall.url, 'https://api.nowpayments.io/v1/invoice');
  assert.equal(sentCall.init.headers['x-api-key'], 'np_test_apikey_1234');
  assert.equal(sentCall.body.price_amount, 9.99);
  assert.equal(sentCall.body.price_currency, 'usd');
  assert.equal(sentCall.body.ipn_callback_url, 'https://addon.example.com/api/billing/nowpayments/webhook');
  assert.ok(sentCall.body.order_id.startsWith(`dc:${reg.user.id}:yearly:`));

  // Signature verification sorts keys recursively
  const sortDeep = (v) => (Array.isArray(v) ? v.map(sortDeep) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortDeep(v[k])]))
    : v);
  const sign = (obj) => crypto.createHmac('sha512', 'np_test_ipn_5678').update(JSON.stringify(sortDeep(obj))).digest('hex');

  const nested = { z: 1, a: { b: 2, a: 3 } };
  assert.equal(verifyNowPaymentsSignature(nested, sign(nested), 'np_test_ipn_5678'), true);
  assert.equal(verifyNowPaymentsSignature({ ...nested, z: 2 }, sign(nested), 'np_test_ipn_5678'), false);

  // Intermediate status ignored
  const waiting = { payment_status: 'waiting', payment_id: 'pay_1', order_id: sentCall.body.order_id, price_amount: 9.99, price_currency: 'usd' };
  assert.equal(handleNowPaymentsWebhook(JSON.stringify(waiting), sign(waiting)).ignored, true);
  assert.equal(verifyApiKey(reg.apiKey).active, false);

  // Underpaid amount rejected
  const low = { payment_status: 'confirmed', payment_id: 'pay_low', order_id: `dc:${reg.user.id}:lifetime:abc`, price_amount: 2.99, price_currency: 'usd' };
  assert.throws(() => handleNowPaymentsWebhook(JSON.stringify(low), sign(low)), /amount mismatch/i);

  // Confirmed activates subscription; follow-up finished with same payment_id is duplicate/idempotent
  const okEvent = { payment_status: 'confirmed', payment_id: 'pay_ok_1', order_id: sentCall.body.order_id, price_amount: 9.99, price_currency: 'usd' };
  assert.equal(handleNowPaymentsWebhook(JSON.stringify(okEvent), sign(okEvent)).ok, true);
  assert.equal(verifyApiKey(reg.apiKey).active, true);
  assert.equal(verifyApiKey(reg.apiKey).plan, 'yearly');

  const finEvent = { ...okEvent, payment_status: 'finished' };
  assert.equal(handleNowPaymentsWebhook(JSON.stringify(finEvent), sign(finEvent)).duplicate, true);

  // Clear removes stored keys
  assert.equal(adminSaveNowPayments({ clear: true }).configured, false);
  assert.equal(checkoutCapabilities().nowpayments, false);
});

test('resolve and playback reject expired owner when SUBSCRIPTION_REQUIRED=true', async (t) => {
  const { app } = await import('./index.js');
  const { createStoredConfig } = await import('./config-store.js');
  const prevSubReq = process.env.SUBSCRIPTION_REQUIRED;
  process.env.SUBSCRIPTION_REQUIRED = 'true';
  const server = app.listen(0);
  t.after(() => {
    server.close();
    if (prevSubReq === undefined) delete process.env.SUBSCRIPTION_REQUIRED;
    else process.env.SUBSCRIPTION_REQUIRED = prevSubReq;
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const email = `exp_${Date.now()}@example.com`;
  const reg = registerUser(email, 'strongpass123');
  adminGrant({ email, plan: 'monthly', status: 'expired' });
  const { token } = createStoredConfig({ provider: 'torbox', providerKey: 'tb-exp-key-123' }, { ownerUserId: reg.user.id });
  const h = 'a'.repeat(40);
  for (const route of [`/resolve/${token}/${h}`, `/playback/${token}/${h}?id=tt1234567`]) {
    const res = await fetch(`${base}${route}`, { redirect: 'manual' });
    assert.equal(res.status, 403, route);
    assert.match(await res.text(), /Subscription expired/i);
  }
});

test('createCheckout converts fetch TimeoutError to 504 AuthError', async (t) => {
  const prevKey = process.env.STRIPE_SECRET_KEY;
  const prevPrice = process.env.STRIPE_PRICE_MONTHLY;
  const realFetch = globalThis.fetch;
  process.env.STRIPE_SECRET_KEY = 'sk_test_timeout';
  process.env.STRIPE_PRICE_MONTHLY = 'price_test_timeout';
  t.after(() => {
    globalThis.fetch = realFetch;
    if (prevKey === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = prevKey;
    if (prevPrice === undefined) delete process.env.STRIPE_PRICE_MONTHLY;
    else process.env.STRIPE_PRICE_MONTHLY = prevPrice;
  });
  let receivedSignal = null;
  globalThis.fetch = async (_url, init) => {
    receivedSignal = init?.signal;
    const err = new Error('timed out');
    err.name = 'TimeoutError';
    throw err;
  };
  await assert.rejects(
    createCheckout({ user: { id: 'u_t', email: 't@example.com' }, planId: 'monthly', gateway: 'stripe', origin: 'https://addon.example.com' }),
    (err) => err.status === 504 && /timed out/i.test(err.message),
  );
  assert.ok(receivedSignal, 'fetch must receive AbortSignal timeout');
});

