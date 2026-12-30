import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { noteInvalidFile } from './unplayable.js';
import { torboxSearchMode, torboxSearchHealth } from './sources/torbox-search.js';
import { getNzbEntry } from './sources/newznab.js';
import { hostGuardSnapshot, hostGuardStates } from './sources/util.js';
import { episodeAvailable, fileMatchesContent, validContentId } from './content-match.js';
import { getMeta } from './sources/meta.js';
import { accountTag } from './account-tag.js';
import express from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isUsable, accounts } from './config.js';
import { isKitsuId, kitsuToImdb } from './kitsu.js';
import { renderPreview } from './pipeline/preview.js';
import { getStreams } from './addon.js';
import { getProvider, NotReadyError, PROVIDER_SHORT } from './debrid.js';
import { getDb, getDbSafe } from './db.js';
import { startRefresher } from './refresher.js';
import { log } from './log.js';
import { inc, observe, snapshot, sourceTimestamps, upstreamSourceTimestamps } from './metrics.js';
import { ipLimit, getClientIp } from './ratelimit.js';
import { maskKey } from './secure-config.js';
import { wrapProxyUrl } from './proxy.js';
import { formatSize } from './parse.js';
import {
  resolveConfig, accessPolicy, checkAccessCode, createStoredConfig, readForEdit, updateStoredConfig, revokeStoredConfig,
  listUserConfigs, readOwnedConfig, updateOwnedConfig, revokeOwnedConfig, ConfigError,
} from './config-store.js';
import { DISCOVERY_CATALOGS, isDiscoveryCatalog, fetchDiscoveryCatalog, TMDB_CATALOGS, isTmdbCatalog, fetchTmdbCatalog } from './catalogs.js';
import {
  PLANS, AuthError, subscriptionRequired, formatSubscription, sessionCookieHeader,
  registerUser, loginUser, getSessionUser, logoutUser, rotateApiKey, verifyApiKey, isUserActive,
  exportUserData, deleteUserAccount,
  redeemInvite, checkAdminSecret, adminGrant, adminCreateInvite,
  getNowPaymentsPublicStatus, adminSaveNowPayments,
  getIndexersPublicStatus, adminSaveIndexers,
  getTmdbRuntimeConfig, getTmdbPublicStatus, adminSaveTmdb,
  checkoutCapabilities, createCheckout, handleStripeWebhook, handleLemonWebhook, handleNowPaymentsWebhook,
} from './billing.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIST = path.resolve(__dirname, '../web/dist');
const PORT = Number(process.env.PORT) || 7000;
const HOST = process.env.HOST || '0.0.0.0';
const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'));

function subscriptionBlocked(resolved) {
  if (!subscriptionRequired()) return false;
  if (!resolved?.stored) return true;
  if (resolved.cfg?.ownerUserId && !isUserActive(resolved.cfg.ownerUserId)) return true;
  return false;
}

function maskConfigForClient(cfg) {
  return {
    ...cfg,
    providerKey: maskKey(cfg.providerKey),
    proxyPassword: maskKey(cfg.proxyPassword),
    extraProviders: (cfg.extraProviders || []).map((e) => ({ ...e, providerKey: maskKey(e.providerKey) })),
    userNewznab: (cfg.userNewznab || []).map((e) => ({ ...e, apiKey: maskKey(e.apiKey) })),
  };
}

export function manifest(configured, cfg = null) {
  const showLibrary = Boolean(configured && cfg?.enableCatalog && cfg.provider !== 'p2p');
  const showDiscovery = Boolean(configured && cfg?.enableDiscoveryCatalogs);
  const catalogs = [];
  if (showLibrary) catalogs.push({ type: 'other', id: 'debridcore-library', name: 'DebridCore Library' });
  if (showDiscovery) catalogs.push(...DISCOVERY_CATALOGS);
  if (configured && cfg?.tmdbCatalogs?.length && getTmdbRuntimeConfig().apiKey) {
    for (const c of TMDB_CATALOGS) {
      if (cfg.tmdbCatalogs.includes(c.id)) catalogs.push(c);
    }
  }
  const hasCatalogs = catalogs.length > 0;
  return {
    id: 'community.debridcore',
    version: pkg.version,
    name: 'DebridCore',
    description: 'Movies & series from public torrent indexes, streamed through your debrid service (Real-Debrid, AllDebrid, Premiumize, TorBox, Debrid-Link, EasyDebrid, Offcloud) or Direct P2P.',
    logo: `${process.env.PUBLIC_URL || ''}/logo.svg`,
    resources: hasCatalogs ? ['stream', 'catalog'] : ['stream'],
    types: showLibrary ? ['movie', 'series', 'other'] : ['movie', 'series'],
    idPrefixes: showLibrary ? ['tt', 'kitsu', 'dc:'] : ['tt', 'kitsu'],
    catalogs,
    behaviorHints: { configurable: true, configurationRequired: !configured },
  };
}

const app = express();
const openCors = cors();
const isHttps = (req) => req.protocol === 'https' || req.get('x-forwarded-proto') === 'https';

app.disable('x-powered-by');
app.set('trust proxy', 'loopback');
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  });
  if (isHttps(req)) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

const baseUrl = (req) => {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, '');
  const rawHost = String(req.get('host') || '');
  const host = /^[a-z0-9.-]+(?::\d+)?$/i.test(rawHost) ? rawHost : `localhost:${PORT}`;
  return `${req.protocol}://${host}`;
};
const usable = (token) => {
  const r = resolveConfig(token);
  return r && isUsable(r.cfg) ? r : null;
};

function buildHealthSnapshot() {
  let db = 'ok';
  let activeConfigs = 0;
  let dbSizeBytes = 0;
  try {
    const d = getDbSafe();
    if (!d) throw new Error('no db');
    d.raw.prepare('SELECT 1').get();
    activeConfigs = d.configs.count();
    const dbPath = process.env.DB_PATH || 'data/simpletv.db';
    if (dbPath !== ':memory:' && fs.existsSync(dbPath)) {
      dbSizeBytes = fs.statSync(dbPath).size;
    }
  } catch {
    db = 'error';
  }
  const snap = snapshot();
  const SAFE_PUBLIC_SOURCE_ID = /^[a-z0-9][a-z0-9_-]*$/i;
  const sources = {};
  for (const [name, n] of Object.entries(snap.counters)) {
    const m = name.match(/^source\.(.+)\.(ok|fail|upstream_ok|upstream_fail)$/);
    if (!m || !SAFE_PUBLIC_SOURCE_ID.test(m[1])) continue;
    sources[m[1]] ??= { ok: 0, fail: 0 };
    if (m[2] === 'ok' || m[2] === 'fail') sources[m[1]][m[2]] = n;
  }
  for (const [name, count] of Object.entries(snap.counters)) {
    if (sources['torbox-search'] && name.startsWith('torbox_search.error.')) {
      const errors = sources['torbox-search'].errors ??= {};
      errors[name.split('.').at(-1)] = count;
    }
  }
  if (sources['torbox-search']) {
    const tbHealth = torboxSearchHealth();
    sources['torbox-search'].mode = tbHealth.mode || torboxSearchMode();
    sources['torbox-search'].dnsStrikes = tbHealth.dnsStrikes;
    sources['torbox-search'].retryInSec = tbHealth.retryInSec;
    sources['torbox-search'].globalDnsFailures = snap.counters['torbox_search.global_dns_failures'] || 0;
    sources['torbox-search'].libraryOk = snap.counters['torbox_search.library_ok'] || 0;
  }
  const MIN_HEALTH_SAMPLES = 5;
  const srcTs = sourceTimestamps();
  const upstreamTs = upstreamSourceTimestamps();
  const guardAll = hostGuardStates();
  const activeGuards = hostGuardSnapshot();
  for (const [id, s] of Object.entries(sources)) {
    const upstreamOk = snap.counters[`source.${id}.upstream_ok`] || 0;
    const upstreamFail = snap.counters[`source.${id}.upstream_fail`] || 0;
    const upstreamAttempts = snap.counters[`source.${id}.attempts`] || 0;
    const cacheHits = snap.counters[`source.${id}.cache_hit`] || 0;
    const coalesced = snap.counters[`source.${id}.coalesced`] || 0;
    const cooldownSkips = snap.counters[`source.${id}.cooldown_skip`] || 0;
    const rateLimited = snap.counters[`source.${id}.rate_limited`] || 0;
    const parseErrors = snap.counters[`source.${id}.parse_error`] || 0;
    const validationErrors = snap.counters[`source.${id}.validation_error`] || 0;
    const upstreamSamples = upstreamOk + upstreamFail;
    const hasUpstreamTelemetry =
      upstreamSamples > 0 ||
      upstreamAttempts > 0 ||
      cacheHits > 0 ||
      coalesced > 0 ||
      cooldownSkips > 0 ||
      rateLimited > 0 ||
      parseErrors > 0 ||
      validationErrors > 0;
    const samples = hasUpstreamTelemetry ? upstreamSamples : (s.ok || 0) + (s.fail || 0);
    const failCount = hasUpstreamTelemetry ? upstreamFail : (s.fail || 0);
    const guard = guardAll[id] || {
      cooldownSec: 0,
      strikes: 0,
      lastSuccessAt: null,
      lastFailureAt: null,
      partialCooldown: false,
      allCooldown: false,
    };
    const ts = hasUpstreamTelemetry
      ? (upstreamTs[id] || { lastSuccessAt: null, lastFailureAt: null })
      : (srcTs[id] || { lastSuccessAt: null, lastFailureAt: null });
    const lastOk = Math.max(ts.lastSuccessAt || 0, guard.lastSuccessAt || 0) || null;
    const lastFail = Math.max(ts.lastFailureAt || 0, guard.lastFailureAt || 0) || null;
    const insufficientData = samples < MIN_HEALTH_SAMPLES;
    s.upstream = {
      ok: hasUpstreamTelemetry ? upstreamOk : (s.ok || 0),
      fail: hasUpstreamTelemetry ? upstreamFail : (s.fail || 0),
      samples,
      attempts: hasUpstreamTelemetry ? upstreamAttempts : samples,
      cacheHits,
      coalesced,
      cooldownSkips,
      rateLimited,
      parseErrors,
      validationErrors,
    };
    s.logical = { ok: s.ok || 0, fail: s.fail || 0 };
    s.samples = samples;
    s.lastSuccessAt = lastOk ? new Date(lastOk).toISOString() : null;
    s.lastFailureAt = lastFail ? new Date(lastFail).toISOString() : null;
    s.cooldown = { active: guard.cooldownSec > 0, remainingSec: guard.cooldownSec, strikes: guard.strikes };
    s.insufficientData = insufficientData;
    if (guard.cooldownSec > 0) {
      s.status = guard.partialCooldown ? 'degraded' : 'cooldown';
    } else if (insufficientData) {
      s.status = failCount > 0 ? 'insufficient_data' : 'ok';
    } else {
      const rate = failCount / samples;
      s.status = rate > 0.7 ? 'down' : rate > 0.15 ? 'degraded' : 'ok';
    }
    if (activeGuards[id]) {
      s.cooldownSec = activeGuards[id].cooldownSec;
      s.strikes = activeGuards[id].strikes;
    }
  }
  return {
    ok: true,
    version: pkg.version,
    uptimeSec: snap.uptimeSec,
    db,
    sources,
    stats: {
      streamRequests: snap.counters['stream.requests'] || 0,
      streamResults: snap.counters['stream.results'] || 0,
      cachedResults: snap.counters['stream.cached_results'] || 0,
      resolveOk: snap.counters['resolve.ok'] || 0,
      resolveErrors: snap.counters['resolve.errors'] || 0,
      activeConfigs,
      dbSizeBytes,
    },
  };
}

app.get('/health', openCors, (_req, res) => {
  const { ok, version, uptimeSec, db, sources } = buildHealthSnapshot();
  res.set('cache-control', 'no-store').json({ ok, version, uptimeSec, db, sources });
});

app.get('/metrics', (req, res) => {
  if (process.env.ADMIN_SECRET) {
    try {
      checkAdminSecret(req);
    } catch (err) {
      return res.status(err.status || 401).json({ error: err.message || 'Admin secret required' });
    }
  } else if (accessPolicy().required && !checkAccessCode(req.query.code)) {
    return res.status(403).json({ error: 'access code required' });
  }
  res.set('cache-control', 'no-store').json(snapshot());
});

app.get('/manifest.json', openCors, (req, res) => {
  const m = manifest(false);
  m.logo = `${baseUrl(req)}/logo.svg`;
  res.json(m);
});

app.get('/:config/manifest.json', openCors, (req, res) => {
  const resolved = usable(req.params.config);
  const m = manifest(Boolean(resolved), resolved?.cfg || null);
  m.logo = `${baseUrl(req)}/logo.svg`;
  res.json(m);
});

// ---------------- payment webhooks (raw body required for HMAC signature verification) ----------------
app.post('/api/billing/stripe/webhook', express.raw({ type: 'application/json', limit: '256kb' }), (req, res) => {
  try {
    const out = handleStripeWebhook(req.body.toString('utf8'), req.headers['stripe-signature']);
    res.json(out);
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

app.post('/api/billing/lemonsqueezy/webhook', express.raw({ type: 'application/json', limit: '256kb' }), (req, res) => {
  try {
    const out = handleLemonWebhook(req.body.toString('utf8'), req.headers['x-signature']);
    res.json(out);
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

app.post('/api/billing/nowpayments/webhook', express.raw({ type: 'application/json', limit: '256kb' }), (req, res) => {
  try {
    const out = handleNowPaymentsWebhook(req.body.toString('utf8'), req.headers['x-nowpayments-sig']);
    res.json(out);
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

// ---------------- stored configs, auth, billing & admin API ----------------
const api = express.Router();
api.use(express.json({ limit: '32kb' }));
api.use(ipLimit({ name: 'api', capacity: 30, perMs: 60_000 }));
const authLimit = ipLimit({ name: 'auth', capacity: 10, perMs: 15 * 60_000 });
const configAuthLimit = ipLimit({ name: 'config-auth', capacity: 12, perMs: 15 * 60_000 });

api.get('/info', (_req, res) => {
  const { required, legacyAllowed } = accessPolicy();
  res.json({
    version: pkg.version,
    accessCodeRequired: required,
    legacyConfigAllowed: legacyAllowed,
    subscriptionRequired: subscriptionRequired(),
    tmdbConfigured: Boolean(getTmdbRuntimeConfig().apiKey),
    gateways: checkoutCapabilities(),
  });
});

api.get('/billing/plans', (_req, res) => {
  const gateways = checkoutCapabilities();
  const billingEnabled = Boolean(gateways.stripe || gateways.lemonsqueezy || gateways.nowpayments);
  res.json({ plans: Object.values(PLANS), gateways, billingEnabled });
});

api.post('/auth/register', authLimit, (req, res) => {
  const { email, password } = req.body || {};
  const { user, token, apiKey } = registerUser(email, password);
  res.set('Set-Cookie', sessionCookieHeader(token, { secure: isHttps(req) }));
  res.status(201).json({
    user,
    subscription: formatSubscription(null),
    apiKey,
    apiKeyPrefix: `${apiKey.slice(0, 12)}...${apiKey.slice(-4)}`,
  });
});

api.post('/auth/login', authLimit, (req, res) => {
  const { email, password } = req.body || {};
  const { user, token } = loginUser(email, password);
  const db = getDb();
  const sub = formatSubscription(db.subscriptions.get(user.id));
  const key = db.apiKeys.getActiveForUser(user.id);
  res.set('Set-Cookie', sessionCookieHeader(token, { secure: isHttps(req) }));
  res.json({ user, subscription: sub, apiKeyPrefix: key?.keyPrefix || null });
});

api.post('/auth/logout', (req, res) => {
  logoutUser(req);
  res.set('Set-Cookie', sessionCookieHeader('', { maxAgeSec: 0, secure: isHttps(req) }));
  res.status(204).end();
});

api.get('/auth/me', (req, res) => {
  const session = getSessionUser(req);
  if (!session) return res.json({ user: null });
  const db = getDb();
  const sub = formatSubscription(db.subscriptions.get(session.userId));
  const key = db.apiKeys.getActiveForUser(session.userId);
  res.json({
    user: { id: session.userId, email: session.email, role: session.role },
    subscription: sub,
    apiKeyPrefix: key?.keyPrefix || null,
  });
});

api.post('/account/rotate-key', (req, res) => {
  const session = getSessionUser(req);
  if (!session) throw new AuthError('Sign in first.', 401);
  const apiKey = rotateApiKey(session.userId);
  res.json({ apiKey, apiKeyPrefix: `${apiKey.slice(0, 12)}...${apiKey.slice(-4)}` });
});

api.post('/account/redeem', authLimit, (req, res) => {
  const session = getSessionUser(req);
  if (!session) throw new AuthError('Sign in first.', 401);
  const subscription = redeemInvite(session.userId, req.body?.code);
  res.json({ subscription });
});

api.post('/account/verify-key', authLimit, (req, res) => {
  const v = verifyApiKey(req.body?.debridcoreKey);
  if (!v.valid) throw new ConfigError(v.reason, 403);
  if (subscriptionRequired() && !v.active) throw new ConfigError(v.reason, 403);
  res.json({ valid: true, active: v.active, plan: v.plan });
});

api.get('/account/export', (req, res) => {
  const session = getSessionUser(req);
  if (!session) throw new AuthError('Sign in first.', 401);
  res.set({
    'cache-control': 'private, no-store',
    'content-disposition': 'attachment; filename="debridcore-account-export.json"',
  }).json(exportUserData(session.userId));
});

api.delete('/account', authLimit, (req, res) => {
  const session = getSessionUser(req);
  if (!session) throw new AuthError('Sign in first.', 401);
  deleteUserAccount(session.userId, req.body?.password);
  res.set('Set-Cookie', sessionCookieHeader('', { maxAgeSec: 0, secure: isHttps(req) }));
  res.status(204).end();
});

api.post('/billing/checkout', async (req, res, next) => {
  try {
    const session = getSessionUser(req);
    if (!session) throw new AuthError('Sign in first to subscribe.', 401);
    if (process.env.NODE_ENV === 'production' && !process.env.PUBLIC_URL) {
      throw new AuthError('Server PUBLIC_URL is not configured.', 503);
    }
    const out = await createCheckout({
      user: { id: session.userId, email: session.email },
      planId: req.body?.plan,
      gateway: req.body?.gateway,
      origin: baseUrl(req),
    });
    res.json(out);
  } catch (err) {
    next(err);
  }
});

api.get('/account/configs', (req, res) => {
  const session = getSessionUser(req);
  if (!session) throw new AuthError('Sign in first.', 401);
  const configs = listUserConfigs(session.userId).map((c) => ({
    ...c,
    manifestUrl: `${baseUrl(req)}/${c.id}/manifest.json`,
  }));
  res.set('cache-control', 'private, no-store').json({ configs });
});

api.get('/account/configs/:id', (req, res) => {
  const session = getSessionUser(req);
  if (!session) throw new AuthError('Sign in first.', 401);
  const cfg = readOwnedConfig(req.params.id, session.userId);
  res.set('cache-control', 'private, no-store').json({
    manifestUrl: `${baseUrl(req)}/${req.params.id}/manifest.json`,
    config: maskConfigForClient(cfg),
  });
});

api.put('/account/configs/:id', (req, res) => {
  const session = getSessionUser(req);
  if (!session) throw new AuthError('Sign in first.', 401);
  const { id, token } = updateOwnedConfig(req.params.id, req.body?.config || {}, session.userId);
  inc('config.updated');
  res.json({ id, token, manifestUrl: `${baseUrl(req)}/${id}/manifest.json` });
});

api.delete('/account/configs/:id', (req, res) => {
  const session = getSessionUser(req);
  if (!session) throw new AuthError('Sign in first.', 401);
  revokeOwnedConfig(req.params.id, session.userId);
  inc('config.revoked');
  res.status(204).end();
});

api.get('/admin/overview', authLimit, (req, res) => {
  checkAdminSecret(req);
  const db = getDb();
  res.json({
    users: db.users.listWithSubs(100),
    invites: db.invites.list(50),
    events: db.paymentEvents.listRecent(30),
    payments: { nowpayments: getNowPaymentsPublicStatus(baseUrl(req)) },
    indexers: getIndexersPublicStatus(),
    tmdb: getTmdbPublicStatus(),
    health: buildHealthSnapshot(),
  });
});

api.put('/admin/tmdb', authLimit, (req, res) => {
  checkAdminSecret(req);
  const tmdb = adminSaveTmdb(req.body || {});
  res.json({ tmdb });
});

api.put('/admin/payments/nowpayments', authLimit, (req, res) => {
  checkAdminSecret(req);
  const nowpayments = adminSaveNowPayments(req.body || {}, baseUrl(req));
  res.json({ nowpayments });
});

api.put('/admin/indexers', authLimit, (req, res) => {
  checkAdminSecret(req);
  const indexers = adminSaveIndexers(req.body || {});
  res.json({ indexers });
});

api.post('/admin/grant', authLimit, (req, res) => {
  checkAdminSecret(req);
  const subscription = adminGrant(req.body || {});
  res.json({ subscription });
});

api.post('/admin/invites', authLimit, (req, res) => {
  checkAdminSecret(req);
  const invite = adminCreateInvite(req.body || {});
  res.status(201).json({ invite });
});

api.post('/preview', (req, res) => {
  const { nameTemplate, titleTemplate, provider } = req.body || {};
  res.json({ streams: renderPreview({ nameTemplate, titleTemplate, provider: /^[A-Z]{2}$/.test(provider || '') ? provider : 'TB' }) });
});

api.post('/config', (req, res) => {
  const { config, editPassword, accessCode, debridcoreKey } = req.body || {};
  let ownerUserId = null;

  if (debridcoreKey) {
    const v = verifyApiKey(debridcoreKey);
    if (!v.valid) throw new ConfigError(v.reason, 403);
    if (subscriptionRequired() && !v.active) throw new ConfigError(v.reason, 403);
    ownerUserId = v.userId;
  } else if (subscriptionRequired()) {
    const session = getSessionUser(req);
    const subOk = session && isUserActive(session.userId);
    if (subOk) {
      ownerUserId = session.userId;
    } else if (!accessCode || !accessPolicy().required || !checkAccessCode(accessCode)) {
      throw new ConfigError('Active DebridCore subscription or API key required. Sign in at Account & Plans.', 403);
    }
  }

  const { id, token } = createStoredConfig(config || {}, { editPassword, accessCode, ownerUserId });
  inc('config.created');
  res.status(201).json({ id, token, manifestUrl: `${baseUrl(req)}/${token}/manifest.json` });
});

api.post('/config/:id/read', configAuthLimit, (req, res) => {
  const cfg = readForEdit(req.params.id, req.body?.editPassword);
  res.json({
    manifestUrl: `${baseUrl(req)}/${req.params.id}/manifest.json`,
    config: maskConfigForClient(cfg),
  });
});

api.put('/config/:id', configAuthLimit, (req, res) => {
  const { id, token } = updateStoredConfig(req.params.id, req.body?.config || {}, req.body?.editPassword);
  inc('config.updated');
  res.json({ id, token, manifestUrl: `${baseUrl(req)}/${token}/manifest.json` });
});

api.delete('/config/:id', configAuthLimit, (req, res) => {
  revokeStoredConfig(req.params.id, req.body?.editPassword);
  inc('config.revoked');
  res.status(204).end();
});

api.use((err, _req, res, _next) => {
  if (err instanceof ConfigError || err instanceof AuthError) return res.status(err.status).json({ error: err.message });
  if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large') return res.status(400).json({ error: 'Bad request body' });
  log.error('[api]', err);
  res.status(500).json({ error: 'Server error' });
});
app.use('/api', api);

// ---------------- Stremio routes ----------------
const compressList = promisify(gzip);
const resolveCache = new Map(); // cacheKey -> { url, exp }
const resolveInFlight = new Map();
const RESOLVE_TTL = 10 * 60_000;

app.get(['/:config/catalog/:type/:id.json', '/:config/catalog/:type/:id/:extra.json'], openCors, ipLimit({ name: 'catalog', capacity: 30, perMs: 60_000 }), async (req, res) => {
  const resolved = usable(req.params.config);
  if (!resolved) return res.json({ metas: [] });
  if (subscriptionBlocked(resolved)) {
    return res.set('cache-control', 'private, no-store').json({ metas: [] });
  }
  if (isDiscoveryCatalog(req.params.id)) {
    if (!resolved.cfg.enableDiscoveryCatalogs) return res.json({ metas: [] });
    const skipMatch = String(req.params.extra || '').match(/(?:^|&)skip=(\d+)/);
    const skip = skipMatch ? Number(skipMatch[1]) : 0;
    const out = await fetchDiscoveryCatalog(req.params.id, { skip });
    return res.set('cache-control', 'private, max-age=300').json(out);
  }
  if (isTmdbCatalog(req.params.id)) {
    if (!resolved.cfg.tmdbCatalogs?.includes(req.params.id)) return res.json({ metas: [] });
    const skipMatch = String(req.params.extra || '').match(/(?:^|&)skip=(\d+)/);
    const skip = skipMatch ? Number(skipMatch[1]) : 0;
    const out = await fetchTmdbCatalog(req.params.id, { skip });
    return res.set('cache-control', 'private, max-age=300').json(out);
  }
  if (req.params.id !== 'debridcore-library' || !resolved.cfg.enableCatalog || resolved.cfg.provider === 'p2p') {
    return res.json({ metas: [] });
  }
  try {
    const provider = getProvider(resolved.cfg.provider, resolved.cfg.providerKey);
    const items = provider.listLibrary ? await provider.listLibrary() : [];
    const metas = items.map((item) => ({
      id: `dc:${item.hash || item.id}`,
      type: 'other',
      name: item.name,
      description: item.size ? formatSize(item.size) : undefined,
    }));
    res.set('cache-control', 'private, max-age=60').json({ metas });
  } catch (err) {
    log.warn('[catalog]', err.message);
    res.set('cache-control', 'private, no-store').json({ metas: [] });
  }
});

app.get('/:config/stream/:type/:id.json', openCors, ipLimit({ name: 'stream', capacity: 60, perMs: 60_000 }), async (req, res) => {
  const resolved = usable(req.params.config);
  if (!resolved) return res.json({ streams: [] });
  if (subscriptionBlocked(resolved)) {
    return res.set('cache-control', 'private, no-store').json({
      streams: [{
        name: 'DebridCore\n[Expired]',
        title: `Subscription expired — renew at ${baseUrl(req)}/#account`,
        externalUrl: `${baseUrl(req)}/#account`,
      }],
    });
  }
  let { type } = req.params;
  let id = req.params.id;
  if (id.startsWith('dc:') && resolved.cfg.provider !== 'p2p') {
    const itemKey = id.slice(3);
    if (/^[a-f0-9]{40}$/i.test(itemKey)) {
      const short = PROVIDER_SHORT[resolved.cfg.provider] || 'DC';
      return res.set('cache-control', 'private, max-age=60').json({
        streams: [{
          name: `[${short} ⚡]\nDebridCore Library`,
          title: `Library item ${itemKey.slice(0, 8)}`,
          url: `${baseUrl(req)}/resolve/${resolved.token}/${itemKey.toLowerCase()}`,
          behaviorHints: { cached: true },
        }],
      });
    }
    return res.json({ streams: [] });
  }
  if (!['movie', 'series', 'anime'].includes(type)) return res.json({ streams: [] });
  if (isKitsuId(id)) {
    const mapped = await kitsuToImdb(id).catch(() => null);
    if (!mapped) return res.json({ streams: [] });
    ({ type, id } = mapped);
  } else if (type === 'anime' || !/^tt\d+/.test(id)) {
    return res.json({ streams: [] });
  }
  if (!validContentId(type, id)) {
    return res.set('cache-control','private, no-store').json({ streams: [] });
  }
  const started = Date.now();
  inc('stream.requests');
  try {
    let partial = false;
    const streams = await getStreams({ type, id, cfg: resolved.cfg, baseUrl: baseUrl(req), configToken: resolved.token,
      onPartial: () => { partial = true; } });
    res.set('server-timing', 'stream;dur=' + (Date.now() - started));
    inc('stream.results', streams.length);
    inc('stream.cached_results', streams.filter(s => s.behaviorHints?.cached === true).length);
    if (!streams.length) inc('stream.empty');
    if (partial) {
      res.set('x-simpletv-partial', '1');
      if (!streams.length) res.set('retry-after', '2');
    }
    res.set('cache-control', streams.length && !partial && !resolved.cfg.includeAioInstant && !resolved.cfg.verifyTracks ? 'private, max-age=300' : 'private, no-store');
    const payload = JSON.stringify({ streams });
    res.vary('Accept-Encoding');
    if (payload.length >= 2048 && req.get('accept-encoding') && req.acceptsEncodings('gzip','identity') === 'gzip') {
      const zipped = await compressList(payload, { level: 2 });
      res.set('Content-Encoding', 'gzip').type('application/json').send(zipped);
      inc('stream.gzip');
    } else {
      res.type('application/json').send(payload);
    }
  } catch (err) {
    inc('stream.errors');
    log.error('[stream]', err);
    res.set('cache-control', 'private, no-store');
    res.json({ streams: [] });
  } finally {
    observe('stream', Date.now() - started);
  }
});

function startResolveMetrics(kind) {
  const started = Date.now();
  let recorded = false;
  inc('resolve.requests');
  inc(`resolve.${kind}.requests`);
  return {
    record(cacheHit) {
      if (recorded) return;
      recorded = true;
      const ms = Date.now() - started;
      observe('resolve', ms);
      observe(`resolve.${kind}`, ms);
      observe(cacheHit ? 'resolve.cache_hit' : 'resolve.cache_miss', ms);
    },
  };
}

async function resolveHandler(req, res, cachedOnly) {
  const resolved = usable(req.params.config);
  const { hash, season, episode } = req.params;
  if (!resolved || !/^[a-f0-9]{40}$/i.test(hash)) return res.status(400).send('Bad request');
  if (subscriptionBlocked(resolved)) {
    return res.status(403).set('cache-control', 'private, no-store').send('Subscription expired');
  }
  // ?p=N picks a backup debrid account (0 = primary) chosen when the list was built.
  const acct = accounts(resolved.cfg)[Number(req.query.p) || 0] || accounts(resolved.cfg)[0];
  const cfg = { ...resolved.cfg, provider: acct.provider, providerKey: acct.providerKey };
  if (cachedOnly) {
    if (acct.provider !== 'torbox' || !req.query.id) return res.status(400).send('Invalid playback request');
    cfg.disableUncached = true;
  }
  const h = hash.toLowerCase();
  const clientIp = getClientIp(req);
  const contentId = req.query.id;
  const type = season != null ? 'series' : 'movie';
  if (contentId != null && (typeof contentId !== 'string' || !validContentId(type, contentId) ||
      (type === 'series' && (Number(contentId.split(':')[1]) !== Number(season) || Number(contentId.split(':')[2]) !== Number(episode))))) {
    return res.status(400).send('Invalid content identity');
  }
  if (type === 'series' && (!/^\d+$/.test(season) || !/^[1-9]\d*$/.test(episode))) return res.status(400).send('Invalid episode');

  const cacheKey = `${cfg.verifyTracks && req.method === 'GET'}:${accountTag(cfg.provider, cfg.providerKey)}:${cfg.disableUncached}:${h}:${season || ''}:${episode || ''}:${contentId || ''}:${clientIp}`;
  const sendRedirect = (url) => {
    res.set('cache-control', 'private, max-age=300');
    res.status(302).set('location', wrapProxyUrl(url, cfg)).end();
  };
  const rm = startResolveMetrics('torrent');
  const hit = resolveCache.get(cacheKey);
  if (hit && hit.exp > Date.now()) {
    inc('resolve.cache_hit');
    inc('resolve.ok');
    inc('resolve.torrent.ok');
    rm.record(true);
    return sendRedirect(hit.url);
  }

  try {
    let matchContent;
    if (contentId) {
      const metaStart = Date.now();
      let meta;
      try {
        meta = await getMeta(type, contentId.split(':')[0], getDbSafe());
      } finally {
        observe('resolve.stage.metadata', Date.now() - metaStart);
      }
      if (!meta?.name) return res.status(503).set('cache-control','private, no-store').send('Content metadata temporarily unavailable');
      if (!episodeAvailable(meta, contentId)) {
        inc('match.unavailable_episode');
        return res.status(404).set('cache-control','private, no-store').send('Episode unavailable');
      }
      matchContent = f => fileMatchesContent(f, meta, type);
    }
    let p = resolveInFlight.get(cacheKey);
    if (!p) {
      const provider = getProvider(cfg.provider, cfg.providerKey);
      p = provider
        .resolve(h, { season, episode, clientIp, matchContent, disableUncached: cfg.disableUncached,
          verifyTracks: req.method === 'GET' && cfg.verifyTracks && cfg.disableUncached && !!contentId })
        .then((url) => {
          if (!url) throw new NotReadyError();
          try {
            if (cfg.provider !== 'p2p') getDbSafe()?.cache.set(cfg.provider, 'shared', [[h, true]]);
          } catch {
            // Shared cache write is best-effort.
          }
          if (resolveCache.size >= 5000) resolveCache.delete(resolveCache.keys().next().value);
          resolveCache.set(cacheKey, { url, exp: Date.now() + RESOLVE_TTL });
          return url;
        })
        .finally(() => resolveInFlight.delete(cacheKey));
      resolveInFlight.set(cacheKey, p);
    }
    const url = await p;
    inc('resolve.ok');
    inc('resolve.torrent.ok');
    sendRedirect(url);
  } catch (err) {
    if (err.code === 'NO_VIDEO' && contentId) {
      noteInvalidFile(accountTag(cfg.provider, cfg.providerKey), contentId, h);
      inc('resolve.invalid_file');
      return res.status(422).set('cache-control', 'private, no-store').send('No matching video file');
    }
    if (err.code === 'NOT_READY') {
      inc('resolve.not_ready');
      return res.status(503).set('retry-after','2').set('cache-control','private, no-store').type('text').send(err.message);
    }
    if (err.code === 'RATE_LIMITED') {
      inc('resolve.rate_limited');
      res.set('retry-after', String(Math.ceil((err.retryAfterMs || 60_000) / 1000)));
      return res.status(429).type('text').send(err.message);
    }
    inc('resolve.errors');
    log.error('[resolve]', err.message, err.data || '');
    const status = err.status || 502;
    const msg = (status === 401 || status === 403)
      ? 'Debrid authentication failed — check your API key'
      : status === 404
        ? 'File not found on debrid provider'
        : 'Debrid provider error — please try again';
    res.status(status).type('text').send(msg);
  } finally {
    rm.record(false);
  }
}
const resolveLimit = ipLimit({ name: 'resolve', capacity: 30, perMs: 60_000 });
const playCached = (req, res) =>
  /^[a-f0-9]{32}$/i.test(req.params.hash) ? usenetResolveHandler(req, res, true) : resolveHandler(req, res, true);
const resolveLink = (req, res) => resolveHandler(req, res, false);
app.get('/playback/:config/:hash', openCors, resolveLimit, playCached);
app.get('/playback/:config/:hash/:season/:episode', openCors, resolveLimit, playCached);
app.get('/resolve/:config/:hash', openCors, resolveLimit, resolveLink);
app.get('/resolve/:config/:hash/:season/:episode', openCors, resolveLimit, resolveLink);

async function usenetResolveHandler(req, res, cachedOnly = false) {
  const resolved = usable(req.params.config);
  const { hash, season, episode } = req.params;
  if (!resolved || !/^[a-f0-9]{32}$/i.test(hash)) return res.status(400).send('Bad request');
  if (subscriptionBlocked(resolved)) {
    return res.status(403).set('cache-control', 'private, no-store').send('Subscription expired');
  }
  const acct = accounts(resolved.cfg)[Number(req.query.p) || 0] || accounts(resolved.cfg)[0];
  if (acct.provider !== 'torbox') return res.status(400).send('TorBox required for Usenet playback');
  const cfg = { ...resolved.cfg, provider: acct.provider, providerKey: acct.providerKey };
  if (cachedOnly) cfg.disableUncached = true;
  const h = hash.toLowerCase();
  const clientIp = getClientIp(req);
  const contentId = req.query.id;
  const type = season != null ? 'series' : 'movie';
  if (contentId != null && (typeof contentId !== 'string' || !validContentId(type, contentId) ||
      (type === 'series' && (Number(contentId.split(':')[1]) !== Number(season) || Number(contentId.split(':')[2]) !== Number(episode))))) {
    return res.status(400).send('Invalid content identity');
  }
  if (type === 'series' && (!/^\d+$/.test(season) || !/^[1-9]\d*$/.test(episode))) return res.status(400).send('Invalid episode');
  const entry = getNzbEntry(h);
  const verifyTracks = req.method === 'GET' && cfg.verifyTracks && cfg.disableUncached && !!contentId;

  const cacheKey = `${verifyTracks}:usenet:${accountTag(cfg.provider, cfg.providerKey)}:${cfg.disableUncached}:${cachedOnly}:${h}:${season || ''}:${episode || ''}:${contentId || ''}:${clientIp}`;
  const sendRedirect = (url) => {
    res.set('cache-control', 'private, max-age=300');
    res.status(302).set('location', wrapProxyUrl(url, cfg)).end();
  };
  const rm = startResolveMetrics('usenet');
  const hit = resolveCache.get(cacheKey);
  if (hit && hit.exp > Date.now()) {
    inc('resolve.cache_hit');
    inc('resolve.ok');
    inc('resolve.usenet.ok');
    rm.record(true);
    return sendRedirect(hit.url);
  }
  try {
    let matchContent;
    if (contentId) {
      const metaStart = Date.now();
      let meta;
      try {
        meta = await getMeta(type, contentId.split(':')[0], getDbSafe());
      } finally {
        observe('resolve.stage.metadata', Date.now() - metaStart);
      }
      if (!meta?.name) return res.status(503).set('cache-control', 'private, no-store').send('Content metadata temporarily unavailable');
      if (!episodeAvailable(meta, contentId)) {
        inc('match.unavailable_episode');
        return res.status(404).set('cache-control', 'private, no-store').send('Episode unavailable');
      }
      if (!entry?.byImdb) matchContent = (f) => fileMatchesContent(f, meta, type);
    }
    let p = resolveInFlight.get(cacheKey);
    if (!p) {
      const provider = getProvider('torbox', cfg.providerKey);
      p = provider
        .resolveUsenet(h, entry?.url || null, { season, episode, clientIp, matchContent, disableUncached: cfg.disableUncached, cachedOnly, verifyTracks, title: entry?.title || '' })
        .then((url) => {
          if (!url) throw new NotReadyError();
          if (resolveCache.size >= 5000) resolveCache.delete(resolveCache.keys().next().value);
          resolveCache.set(cacheKey, { url, exp: Date.now() + RESOLVE_TTL });
          return url;
        })
        .finally(() => resolveInFlight.delete(cacheKey));
      resolveInFlight.set(cacheKey, p);
    }
    const url = await p;
    inc('resolve.ok');
    inc('resolve.usenet.ok');
    sendRedirect(url);
  } catch (err) {
    if (err.code === 'NO_VIDEO') {
      inc('resolve.invalid_file');
      return res.status(422).set('cache-control', 'private, no-store').send('No matching video file');
    }
    if (err.code === 'NOT_READY') {
      inc('resolve.not_ready');
      return res.status(503).set('retry-after', '2').set('cache-control', 'private, no-store').type('text').send(err.message);
    }
    if (err.code === 'RATE_LIMITED') {
      inc('resolve.rate_limited');
      res.set('retry-after', String(Math.ceil((err.retryAfterMs || 60_000) / 1000)));
      return res.status(429).type('text').send(err.message);
    }
    inc('resolve.errors');
    log.error('[usenet-resolve]', err.message);
    const status = err.status || 502;
    const msg = status === 403
      ? (err.message || 'TorBox Pro plan required for Usenet streams')
      : status === 401
        ? 'Debrid authentication failed — check your API key'
        : status === 404
          ? (err.message || 'Usenet link expired — refresh streams in Stremio')
          : 'Usenet resolve error — please try again';
    res.status(status).set('cache-control', 'private, no-store').type('text').send(msg);
  } finally {
    rm.record(false);
  }
}
const usenetLink = (req, res) => usenetResolveHandler(req, res, false);
app.get('/usenet/:config/:hash', openCors, resolveLimit, usenetLink);
app.get('/usenet/:config/:hash/:season/:episode', openCors, resolveLimit, usenetLink);

// Configure UI (React build). /configure and /:config/configure both open it;
// the client reads an existing config from the URL to pre-fill the form.
if (fs.existsSync(WEB_DIST)) {
  app.use(express.static(WEB_DIST, { index: false }));
  const sendIndex = (_req, res) => res.sendFile(path.join(WEB_DIST, 'index.html'));
  app.get('/', sendIndex);
  app.get('/configure', sendIndex);
  app.get('/:config/configure', sendIndex);
} else {
  app.get('/', (_req, res) => res.type('text').send('Run `npm run build` to build the configure UI.'));
}

// Listen only when run directly (`node server/index.js`), so tests can import the app.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  app.listen(PORT, HOST, () => log.info(`DebridCore addon listening on http://${HOST}:${PORT}`));
  const db = getDbSafe();
  if (db && process.env.REFRESH !== 'off') startRefresher(db);
  if (!process.env.CONFIG_SECRET) log.warn('[config] CONFIG_SECRET is not set: install links depend on data/secret.key. On hosting that wipes the disk (e.g. Render free) set CONFIG_SECRET, or links stop working after a restart.');
}

export { app };
