import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { openDb } from './db.js';
import {
  PLANS, isSubscriptionActive, registerUser, loginUser, rotateApiKey,
  verifyApiKey, redeemInvite, adminGrant, adminCreateInvite,
  verifyStripeSignature, getSessionUser,
  exportUserData, deleteUserAccount, pruneAuthData,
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
