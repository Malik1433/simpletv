// User accounts, subscriptions, DebridCore API keys, invite codes, and payment webhooks.

import crypto from 'node:crypto';
import { getDb } from './db.js';
import { hashPassword, verifyPassword, encrypt, decrypt, maskKey, isMasked } from './secure-config.js';
import { log } from './log.js';

export const PLANS = {
  monthly: { id: 'monthly', name: 'Monthly', priceCents: 299, priceLabel: '$2.99', interval: 'month', days: 30 },
  yearly: { id: 'yearly', name: 'Yearly', priceCents: 999, priceLabel: '$9.99', interval: 'year', days: 365 },
  lifetime: { id: 'lifetime', name: 'Lifetime', priceCents: 4999, priceLabel: '$49.99', interval: 'once', days: null },
};

const SESSION_TTL_MS = 30 * 24 * 3600_000;
const DAY_MS = 24 * 3600_000;

export class AuthError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

export function subscriptionRequired() {
  return /^(1|true|yes|on)$/i.test(String(process.env.SUBSCRIPTION_REQUIRED || ''));
}

export function isSubscriptionActive(sub, now = Date.now()) {
  if (!sub || sub.status !== 'active') return false;
  if (sub.expiresAt === null || sub.expiresAt === undefined) return true; // lifetime
  return Number(sub.expiresAt) > now;
}

export function formatSubscription(sub, now = Date.now()) {
  if (!sub) return { plan: 'free', status: 'inactive', active: false, expiresAt: null };
  const active = isSubscriptionActive(sub, now);
  return {
    plan: sub.plan,
    status: active ? 'active' : 'expired',
    active,
    expiresAt: sub.expiresAt ?? null,
    provider: sub.provider || 'manual',
  };
}

// ---------------- Sessions & Cookies ----------------
function parseCookies(req) {
  const raw = String(req.headers.cookie || '');
  const out = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

export function sessionCookieHeader(token, { maxAgeSec = 30 * 24 * 3600, secure = false } = {}) {
  const parts = [
    `dc_session=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function registerUser(email, password) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) throw new AuthError('Enter a valid email address.');
  if (String(password || '').length < 8) throw new AuthError('Password must be at least 8 characters.');
  const db = getDb();
  if (db.users.getByEmail(cleanEmail)) throw new AuthError('An account with this email already exists.', 409);

  const userId = `u_${crypto.randomBytes(12).toString('base64url')}`;
  db.users.create(userId, cleanEmail, hashPassword(password), 'user');
  const token = crypto.randomBytes(32).toString('base64url');
  db.sessions.create(sha256(token), userId, Date.now() + SESSION_TTL_MS);
  const apiKey = rotateApiKey(userId);
  return { user: { id: userId, email: cleanEmail, role: 'user' }, token, apiKey };
}

export function loginUser(email, password) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const db = getDb();
  const user = db.users.getByEmail(cleanEmail);
  if (!user || !verifyPassword(String(password || ''), user.passwordHash)) {
    throw new AuthError('Invalid email or password.', 401);
  }
  const token = crypto.randomBytes(32).toString('base64url');
  db.sessions.create(sha256(token), user.id, Date.now() + SESSION_TTL_MS);
  return { user: { id: user.id, email: user.email, role: user.role }, token };
}

export function getSessionUser(req) {
  const cookies = parseCookies(req);
  const raw = cookies.dc_session;
  if (!raw) return null;
  try {
    const db = getDb();
    return db.sessions.get(sha256(raw));
  } catch {
    return null;
  }
}

export function logoutUser(req) {
  const cookies = parseCookies(req);
  const raw = cookies.dc_session;
  if (!raw) return;
  try {
    getDb().sessions.remove(sha256(raw));
  } catch { /* ignore */ }
}

export function exportUserData(userId) {
  const db = getDb();
  const user = db.users.getById(userId);
  if (!user) throw new AuthError('Account not found.', 404);
  return {
    exportedAt: new Date().toISOString(),
    user,
    subscription: formatSubscription(db.subscriptions.get(userId)),
    apiKeys: db.apiKeys.listForUser(userId),
    paymentEvents: db.paymentEvents.listForUser(userId),
  };
}

export function deleteUserAccount(userId, password) {
  const db = getDb();
  const user = db.users.getWithPasswordById(userId);
  if (!user) throw new AuthError('Account not found.', 404);
  if (!verifyPassword(String(password || ''), user.passwordHash)) {
    throw new AuthError('Current password is required to delete your account.', 401);
  }
  db.users.deleteById(userId);
  return { deleted: true };
}

export function pruneAuthData({ now = Date.now(), paymentRetentionDays = 180 } = {}) {
  const db = getDb();
  const sessionsRemoved = db.sessions.pruneExpired(now);
  const eventsRemoved = db.paymentEvents.pruneOlderThan(now - paymentRetentionDays * DAY_MS);
  return { sessionsRemoved, eventsRemoved };
}

// ---------------- API Keys ----------------
export function rotateApiKey(userId) {
  const db = getDb();
  const raw = `dc_live_${crypto.randomBytes(20).toString('hex')}`;
  const id = `k_${crypto.randomBytes(8).toString('hex')}`;
  const prefix = `${raw.slice(0, 12)}...${raw.slice(-4)}`;
  db.apiKeys.rotate(id, userId, sha256(raw), prefix);
  return raw;
}

export function verifyApiKey(rawKey) {
  const key = String(rawKey || '').trim();
  if (!key.startsWith('dc_live_')) return { valid: false, active: false, reason: 'Invalid DebridCore API key format.' };
  const db = getDb();
  const row = db.apiKeys.lookup(sha256(key));
  if (!row || row.revoked) return { valid: false, active: false, reason: 'API key is invalid or revoked.' };
  const active = isSubscriptionActive({ status: row.status, expiresAt: row.expiresAt });
  return {
    valid: true,
    active,
    userId: row.userId,
    plan: row.plan || 'free',
    expiresAt: row.expiresAt ?? null,
    reason: active ? null : 'Your DebridCore subscription is inactive or expired.',
  };
}

export function isUserActive(userId) {
  if (!userId) return true; // legacy/unowned install
  try {
    const sub = getDb().subscriptions.get(userId);
    return isSubscriptionActive(sub);
  } catch (err) {
    log.error('[billing] isUserActive DB error', err);
    return false;
  }
}

// ---------------- Invite / Gift Codes ----------------
export function redeemInvite(userId, rawCode) {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code) throw new AuthError('Enter an invite or gift code.');
  const db = getDb();
  const inv = db.invites.redeem(code);
  if (!inv) throw new AuthError('Invite code is invalid or already used.', 404);
  const expiresAt = inv.days ? Date.now() + Number(inv.days) * DAY_MS : null;
  db.subscriptions.upsert({ userId, plan: inv.plan, status: 'active', expiresAt, provider: 'invite' });
  return formatSubscription(db.subscriptions.get(userId));
}

// ---------------- Admin ----------------
export function checkAdminSecret(req) {
  const want = String(process.env.ADMIN_SECRET || '').trim();
  if (!want) throw new AuthError('Admin panel is disabled (ADMIN_SECRET not configured).', 503);
  const got = String(req.headers['x-admin-secret'] || '');
  const a = Buffer.from(want);
  const b = Buffer.from(got);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new AuthError('Invalid admin secret.', 403);
  }
}

export function adminGrant({ email, plan = 'yearly', status = 'active', days = 365 }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const db = getDb();
  const user = db.users.getByEmail(cleanEmail);
  if (!user) throw new AuthError(`User not found: ${cleanEmail}`, 404);
  if (!PLANS[plan]) throw new AuthError('Invalid plan.');
  const expiresAt = status !== 'active'
    ? Date.now() - 1000
    : plan === 'lifetime' || days === null
      ? null
      : Date.now() + Number(days || PLANS[plan].days || 30) * DAY_MS;
  db.subscriptions.upsert({ userId: user.id, plan, status, expiresAt, provider: 'admin' });
  return formatSubscription(db.subscriptions.get(user.id));
}

export function adminCreateInvite({ plan = 'yearly', days = 365, maxUses = 1 }) {
  if (!PLANS[plan]) throw new AuthError('Invalid plan.');
  const code = `DC-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const d = plan === 'lifetime' ? null : Number(days || PLANS[plan].days || 365);
  getDb().invites.create(code, plan, d, Math.max(1, Number(maxUses) || 1));
  return { code, plan, days: d, maxUses: Math.max(1, Number(maxUses) || 1) };
}

// ---------------- Encrypted Payment Settings (Admin Panel) ----------------
const NP_SETTING_KEY = 'nowpayments';
const NP_AAD = 'setting:nowpayments';

function readStoredNowPayments() {
  try {
    const row = getDb().settings.get(NP_SETTING_KEY);
    if (!row?.blob) return null;
    const parsed = decrypt(row.blob, NP_AAD);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (err) {
    log.warn('[billing] failed to read NOWPayments settings', err.message);
    return null;
  }
}

function getNowPaymentsConfig() {
  const stored = readStoredNowPayments();
  const envApiKey = String(process.env.NOWPAYMENTS_API_KEY || '').trim();
  const envIpnSecret = String(process.env.NOWPAYMENTS_IPN_SECRET || '').trim();
  const storedApiKey = String(stored?.apiKey || '').trim();
  const storedIpnSecret = String(stored?.ipnSecret || '').trim();
  const apiKey = storedApiKey || envApiKey;
  const ipnSecret = storedIpnSecret || envIpnSecret;
  const sandbox = typeof stored?.sandbox === 'boolean' ? stored.sandbox : process.env.NOWPAYMENTS_SANDBOX === 'true';
  const source = (storedApiKey || storedIpnSecret) ? 'admin' : (envApiKey || envIpnSecret) ? 'env' : 'none';
  return { apiKey, ipnSecret, sandbox, source };
}

export function getNowPaymentsPublicStatus(origin = '') {
  const cfg = getNowPaymentsConfig();
  return {
    configured: Boolean(cfg.apiKey && cfg.ipnSecret),
    hasApiKey: Boolean(cfg.apiKey),
    hasIpnSecret: Boolean(cfg.ipnSecret),
    apiKeyMasked: maskKey(cfg.apiKey),
    ipnSecretMasked: maskKey(cfg.ipnSecret),
    sandbox: Boolean(cfg.sandbox),
    source: cfg.source,
    webhookUrl: origin ? `${origin.replace(/\/+$/, '')}/api/billing/nowpayments/webhook` : '/api/billing/nowpayments/webhook',
  };
}

export function adminSaveNowPayments({ apiKey, ipnSecret, sandbox, clear = false } = {}, origin = '') {
  const db = getDb();
  if (clear === true) {
    db.settings.remove(NP_SETTING_KEY);
    return getNowPaymentsPublicStatus(origin);
  }
  const prev = readStoredNowPayments() || { apiKey: '', ipnSecret: '', sandbox: false };
  const next = {
    apiKey: String(prev.apiKey || '').trim(),
    ipnSecret: String(prev.ipnSecret || '').trim(),
    sandbox: Boolean(prev.sandbox),
  };
  if (apiKey !== undefined && !isMasked(apiKey)) next.apiKey = String(apiKey).trim();
  if (ipnSecret !== undefined && !isMasked(ipnSecret)) next.ipnSecret = String(ipnSecret).trim();
  if (typeof sandbox === 'boolean') next.sandbox = sandbox;

  if (!next.apiKey && !next.ipnSecret) {
    db.settings.remove(NP_SETTING_KEY);
  } else {
    db.settings.set(NP_SETTING_KEY, encrypt(next, NP_AAD));
  }
  return getNowPaymentsPublicStatus(origin);
}

// ---------------- Encrypted Indexer Settings (Newznab & Torznab / Prowlarr) ----------------
const INDEXERS_SETTING_KEY = 'indexers';
const INDEXERS_AAD = 'setting:indexers';

function readStoredIndexers() {
  try {
    const row = getDb().settings.get(INDEXERS_SETTING_KEY);
    if (!row?.blob) return { newznab: [], torznab: [] };
    const parsed = decrypt(row.blob, INDEXERS_AAD);
    if (!parsed || typeof parsed !== 'object') return { newznab: [], torznab: [] };
    const cleanList = (arr) => (Array.isArray(arr) ? arr : [])
      .filter((x) => x && typeof x.url === 'string' && x.url.trim())
      .slice(0, 10)
      .map((x) => ({
        name: String(x.name || '').trim().slice(0, 40),
        url: String(x.url || '').trim(),
        apiKey: String(x.apiKey || '').trim(),
      }));
    return { newznab: cleanList(parsed.newznab), torznab: cleanList(parsed.torznab) };
  } catch (err) {
    log.warn('[billing] failed to read indexer settings', err.message);
    return { newznab: [], torznab: [] };
  }
}

export function getIndexersRuntimeConfig() {
  try {
    return readStoredIndexers();
  } catch {
    return { newznab: [], torznab: [] };
  }
}

export function getIndexersPublicStatus() {
  const stored = readStoredIndexers();
  const countEnv = (raw) => String(raw || '').split(',').filter((s) => /^https?:\/\//i.test(s.trim())).length;
  const maskList = (list) => list.map((x) => ({
    name: x.name,
    url: x.url,
    hasApiKey: Boolean(x.apiKey),
    apiKeyMasked: maskKey(x.apiKey),
  }));
  return {
    newznab: maskList(stored.newznab),
    torznab: maskList(stored.torznab),
    envNewznabCount: countEnv(process.env.NEWZNAB_URLS),
    envTorznabCount: countEnv(process.env.TORZNAB_URLS),
  };
}

function normalizeIndexerList(rawList, prevList) {
  if (!Array.isArray(rawList)) return prevList;
  const out = [];
  for (let i = 0; i < rawList.length; i++) {
    const entry = rawList[i];
    if (!entry || typeof entry !== 'object') continue;
    const rawUrl = String(entry.url || '').trim();
    const rawKey = String(entry.apiKey || '').trim();
    if (!rawUrl && !rawKey) continue;
    let parsedUrl;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      throw new AuthError('Invalid indexer URL.', 400);
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new AuthError('Invalid indexer URL.', 400);
    }
    const cleanUrl = parsedUrl.toString().replace(/\/+$/, '');
    const name = String(entry.name || '').trim().slice(0, 40) || parsedUrl.hostname;
    let apiKey = rawKey;
    if (isMasked(rawKey)) {
      const match = prevList.find((p) => p.url === cleanUrl) || prevList[i];
      apiKey = match ? String(match.apiKey || '').trim() : '';
    }
    out.push({ name, url: cleanUrl, apiKey });
    if (out.length >= 10) break;
  }
  return out;
}

export function adminSaveIndexers({ newznab, torznab } = {}) {
  const db = getDb();
  const prev = readStoredIndexers();
  const next = {
    newznab: newznab === undefined ? prev.newznab : normalizeIndexerList(newznab, prev.newznab),
    torznab: torznab === undefined ? prev.torznab : normalizeIndexerList(torznab, prev.torznab),
  };
  if (!next.newznab.length && !next.torznab.length) {
    db.settings.remove(INDEXERS_SETTING_KEY);
  } else {
    db.settings.set(INDEXERS_SETTING_KEY, encrypt(next, INDEXERS_AAD));
  }
  return getIndexersPublicStatus();
}

// ---------------- Encrypted TMDB Catalog API Key ----------------
const TMDB_SETTING_KEY = 'tmdb';
const TMDB_AAD = 'setting:tmdb';

function readStoredTmdb() {
  try {
    const row = getDb().settings.get(TMDB_SETTING_KEY);
    if (!row?.blob) return null;
    const parsed = decrypt(row.blob, TMDB_AAD);
    return parsed && typeof parsed === 'object' ? { apiKey: String(parsed.apiKey || '').trim() } : null;
  } catch (err) {
    log.warn('[billing] failed to read TMDB settings', err.message);
    return null;
  }
}

export function getTmdbRuntimeConfig() {
  try {
    const stored = readStoredTmdb();
    const storedKey = String(stored?.apiKey || '').trim();
    const envKey = String(process.env.TMDB_API_KEY || '').trim();
    const apiKey = storedKey || envKey;
    const source = storedKey ? 'admin' : envKey ? 'env' : 'none';
    return { apiKey, source };
  } catch {
    const envKey = String(process.env.TMDB_API_KEY || '').trim();
    return { apiKey: envKey, source: envKey ? 'env' : 'none' };
  }
}

export function getTmdbPublicStatus() {
  const cfg = getTmdbRuntimeConfig();
  return {
    configured: Boolean(cfg.apiKey),
    hasApiKey: Boolean(cfg.apiKey),
    apiKeyMasked: maskKey(cfg.apiKey),
    source: cfg.source,
  };
}

export function adminSaveTmdb({ apiKey, clear = false } = {}) {
  const db = getDb();
  if (clear === true) {
    db.settings.remove(TMDB_SETTING_KEY);
    return getTmdbPublicStatus();
  }
  const prev = readStoredTmdb() || { apiKey: '' };
  let nextKey = String(prev.apiKey || '').trim();
  if (apiKey !== undefined && !isMasked(apiKey)) {
    nextKey = String(apiKey).trim().slice(0, 512);
  }
  if (!nextKey) {
    db.settings.remove(TMDB_SETTING_KEY);
  } else {
    db.settings.set(TMDB_SETTING_KEY, encrypt({ apiKey: nextKey }, TMDB_AAD));
  }
  return getTmdbPublicStatus();
}

// ---------------- Checkout & Webhooks ----------------
export function checkoutCapabilities() {
  const stripeReady = Boolean(process.env.STRIPE_SECRET_KEY && (process.env.STRIPE_PRICE_MONTHLY || process.env.STRIPE_PRICE_YEARLY || process.env.STRIPE_PRICE_LIFETIME));
  const lemonReady = Boolean(process.env.LEMONSQUEEZY_API_KEY && process.env.LEMONSQUEEZY_STORE_ID && (process.env.LEMONSQUEEZY_VARIANT_MONTHLY || process.env.LEMONSQUEEZY_VARIANT_YEARLY || process.env.LEMONSQUEEZY_VARIANT_LIFETIME));
  const np = getNowPaymentsConfig();
  const npReady = Boolean(np.apiKey && np.ipnSecret);
  return { stripe: stripeReady, lemonsqueezy: lemonReady, nowpayments: npReady };
}

export async function createCheckout({ user, planId, gateway, origin }) {
  const plan = PLANS[planId];
  if (!plan) throw new AuthError('Invalid plan.');

  if ((gateway === 'stripe' || !gateway) && process.env.STRIPE_SECRET_KEY) {
    const priceId = process.env[`STRIPE_PRICE_${planId.toUpperCase()}`];
    if (!priceId) throw new AuthError(`Stripe price not configured for ${planId}.`, 503);
    const body = new URLSearchParams({
      mode: planId === 'lifetime' ? 'payment' : 'subscription',
      'line_items[0][price]': priceId,
      'line_items[0][quantity]': '1',
      success_url: `${origin}/#account`,
      cancel_url: `${origin}/#pricing`,
      client_reference_id: user.id,
      customer_email: user.email,
      'metadata[userId]': user.id,
      'metadata[plan]': planId,
    });
    let res;
    try {
      res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST',
        headers: { authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`, 'content-type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err) {
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') throw new AuthError('Stripe checkout timed out.', 504);
      throw err;
    }
    const data = await res.json();
    if (!res.ok) throw new AuthError(data?.error?.message || 'Stripe checkout failed.', 502);
    return { url: data.url, gateway: 'stripe' };
  }

  if ((gateway === 'lemonsqueezy' || !gateway) && process.env.LEMONSQUEEZY_API_KEY && process.env.LEMONSQUEEZY_STORE_ID) {
    const variantId = process.env[`LEMONSQUEEZY_VARIANT_${planId.toUpperCase()}`];
    if (!variantId) throw new AuthError(`LemonSqueezy variant not configured for ${planId}.`, 503);
    let res;
    try {
      res = await fetch('https://api.lemonsqueezy.com/v1/checkouts', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${process.env.LEMONSQUEEZY_API_KEY}`,
          accept: 'application/vnd.api+json',
          'content-type': 'application/vnd.api+json',
        },
        body: JSON.stringify({
          data: {
            type: 'checkouts',
            attributes: {
              checkout_data: { email: user.email, custom: { user_id: user.id, plan: planId } },
              product_options: { redirect_url: `${origin}/#account` },
            },
            relationships: {
              store: { data: { type: 'stores', id: String(process.env.LEMONSQUEEZY_STORE_ID) } },
              variant: { data: { type: 'variants', id: String(variantId) } },
            },
          },
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err) {
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') throw new AuthError('LemonSqueezy checkout timed out.', 504);
      throw err;
    }
    const data = await res.json();
    const url = data?.data?.attributes?.url;
    if (!res.ok || !url) throw new AuthError('LemonSqueezy checkout failed.', 502);
    return { url, gateway: 'lemonsqueezy' };
  }

  if (gateway === 'nowpayments' || !gateway) {
    const np = getNowPaymentsConfig();
    if (np.apiKey && np.ipnSecret) {
      const base = np.sandbox ? 'https://api-sandbox.nowpayments.io' : 'https://api.nowpayments.io';
      const orderId = `dc:${user.id}:${planId}:${crypto.randomBytes(6).toString('hex')}`;
      let res;
      try {
        res = await fetch(`${base}/v1/invoice`, {
          method: 'POST',
          headers: { 'x-api-key': np.apiKey, 'content-type': 'application/json' },
          body: JSON.stringify({
            price_amount: Number((plan.priceCents / 100).toFixed(2)),
            price_currency: 'usd',
            order_id: orderId,
            order_description: `DebridCore ${plan.name} Plan`,
            ipn_callback_url: `${origin}/api/billing/nowpayments/webhook`,
            success_url: `${origin}/#account`,
            cancel_url: `${origin}/#pricing`,
          }),
          signal: AbortSignal.timeout(10_000),
        });
      } catch (err) {
        if (err?.name === 'TimeoutError' || err?.name === 'AbortError') throw new AuthError('NOWPayments checkout timed out.', 504);
        throw err;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.invoice_url) {
        throw new AuthError(data?.message || 'NOWPayments checkout failed.', 502);
      }
      return { url: data.invoice_url, gateway: 'nowpayments' };
    }
  }

  return {
    manual: true,
    message: 'Payment checkout is not connected yet. Redeem an invite code or ask the admin to activate your account.',
  };
}

export function verifyStripeSignature(rawBody, sigHeader, secret, { toleranceSec = 300, nowSec = Math.floor(Date.now() / 1000) } = {}) {
  if (!sigHeader || !secret) return false;
  let t = '';
  const v1s = [];
  for (const part of String(sigHeader).split(',')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k === 't') t = v;
    else if (k === 'v1' && v) v1s.push(v);
  }
  if (!/^\d+$/.test(t) || !v1s.length) return false;
  if (Math.abs(nowSec - Number(t)) > toleranceSec) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  const a = Buffer.from(expected);
  return v1s.some((sig) => {
    const b = Buffer.from(sig);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  });
}

export function handleStripeWebhook(rawBody, sigHeader) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !verifyStripeSignature(rawBody, sigHeader, secret)) {
    throw new AuthError('Invalid Stripe signature.', 400);
  }
  const event = JSON.parse(rawBody);
  const db = getDb();
  const obj = event.data?.object || {};
  const userId = obj.client_reference_id || obj.metadata?.userId;
  if (!db.paymentEvents.recordOnce(event.id, 'stripe', userId, { type: event.type })) return { duplicate: true };

  if (event.type === 'checkout.session.completed' || event.type === 'invoice.paid') {
    const planId = obj.metadata?.plan && PLANS[obj.metadata.plan] ? obj.metadata.plan : 'yearly';
    if (userId && db.users.getById(userId)) {
      const days = PLANS[planId].days;
      const expiresAt = days ? Date.now() + (days + 2) * DAY_MS : null; // +2d grace
      db.subscriptions.upsert({
        userId,
        plan: planId,
        status: 'active',
        expiresAt,
        provider: 'stripe',
        customerId: obj.customer || null,
        externalSubId: obj.subscription || null,
      });
    }
  } else if (event.type === 'customer.subscription.deleted' && userId && db.users.getById(userId)) {
    db.subscriptions.upsert({ userId, plan: 'monthly', status: 'expired', expiresAt: Date.now() - 1000, provider: 'stripe' });
  }
  return { ok: true };
}

export function handleLemonWebhook(rawBody, sigHeader) {
  const secret = process.env.LEMONSQUEEZY_WEBHOOK_SECRET;
  if (!secret || !sigHeader) throw new AuthError('Invalid LemonSqueezy signature.', 400);
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(sigHeader));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new AuthError('Invalid LemonSqueezy signature.', 400);
  }
  const event = JSON.parse(rawBody);
  const meta = event.meta || {};
  const custom = meta.custom_data || {};
  const userId = custom.user_id;
  const planId = custom.plan && PLANS[custom.plan] ? custom.plan : 'yearly';
  const eventId = `ls_${meta.event_name}_${event.data?.id}_${event.data?.attributes?.updated_at || ''}`;
  const db = getDb();
  if (!db.paymentEvents.recordOnce(eventId, 'lemonsqueezy', userId, { event: meta.event_name })) return { duplicate: true };

  if (userId && db.users.getById(userId)) {
    const ev = meta.event_name;
    if (ev === 'order_created' || ev === 'subscription_created' || ev === 'subscription_updated') {
      const days = PLANS[planId].days;
      const expiresAt = days ? Date.now() + (days + 2) * DAY_MS : null;
      db.subscriptions.upsert({ userId, plan: planId, status: 'active', expiresAt, provider: 'lemonsqueezy', externalSubId: String(event.data?.id || '') });
    } else if (ev === 'subscription_cancelled' || ev === 'subscription_expired') {
      db.subscriptions.upsert({ userId, plan: planId, status: 'expired', expiresAt: Date.now() - 1000, provider: 'lemonsqueezy' });
    }
  }
  return { ok: true };
}

function sortKeysDeep(value) {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value).sort()) out[k] = sortKeysDeep(value[k]);
    return out;
  }
  return value;
}

export function verifyNowPaymentsSignature(payloadObj, sigHeader, secret) {
  if (!payloadObj || typeof payloadObj !== 'object' || !sigHeader || !secret) return false;
  const expected = crypto.createHmac('sha512', secret).update(JSON.stringify(sortKeysDeep(payloadObj))).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(sigHeader).trim().toLowerCase());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function handleNowPaymentsWebhook(rawBody, sigHeader) {
  const secret = getNowPaymentsConfig().ipnSecret;
  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    throw new AuthError('Invalid NOWPayments payload.', 400);
  }
  if (!secret || !verifyNowPaymentsSignature(event, sigHeader, secret)) {
    throw new AuthError('Invalid NOWPayments signature.', 400);
  }
  const status = String(event.payment_status || '').toLowerCase();
  if (status !== 'confirmed' && status !== 'finished') {
    return { ok: true, ignored: true, status };
  }
  const parts = String(event.order_id || '').split(':');
  const userId = parts[1] || '';
  const planId = parts[2] || '';
  if (parts[0] !== 'dc' || !userId || !PLANS[planId]) {
    throw new AuthError('Invalid order_id.', 400);
  }
  const minAmount = (PLANS[planId].priceCents / 100) - 0.01;
  if (String(event.price_currency || '').toLowerCase() !== 'usd' || !(Number(event.price_amount) >= minAmount)) {
    throw new AuthError('Payment amount mismatch.', 400);
  }
  const eventId = `np_${event.payment_id || event.invoice_id || event.order_id}`;
  const db = getDb();
  if (!db.paymentEvents.recordOnce(eventId, 'nowpayments', userId, { status, orderId: event.order_id, priceAmount: event.price_amount })) {
    return { duplicate: true };
  }
  if (db.users.getById(userId)) {
    const days = PLANS[planId].days;
    const expiresAt = days ? Date.now() + (days + 2) * DAY_MS : null;
    db.subscriptions.upsert({
      userId,
      plan: planId,
      status: 'active',
      expiresAt,
      provider: 'nowpayments',
      externalSubId: String(event.payment_id || event.invoice_id || ''),
    });
  }
  return { ok: true };
}
