// Turns the {config} segment of an addon URL into settings, and manages stored configs.
//   c_<22 chars>  -> stored, encrypted config (preferred; the URL holds no key)
//   eyJ...        -> legacy Debridio-style base64 JSON (allowed unless policy forbids)

import crypto from 'node:crypto';
import { getDbSafe } from './db.js';
import { decodeConfig, normalizeConfig, isUsable, safeHttpUrl } from './config.js';
import { compileSafeRegex, RegexError } from './safe-regex.js';

/** Reject settings that can't be saved as given (instead of silently dropping them). */
function validate(cfg) {
  for (const field of ['requireRegex', 'excludeRegex']) {
    try {
      compileSafeRegex(cfg[field]);
    } catch (err) {
      if (err instanceof RegexError) throw new ConfigError(`${field === 'requireRegex' ? 'Must match' : 'Must not match'} regex: ${err.message}`);
      throw err;
    }
  }
}
import { newId, encrypt, decrypt, hashPassword, verifyPassword, isMasked } from './secure-config.js';

export class ConfigError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const truthy = (v) => /^(1|true|yes|on)$/i.test(String(v || ''));

/** Invite-only mode is on when ACCESS_CODE is set (comma-separated codes). */
export function accessPolicy() {
  const codes = String(process.env.ACCESS_CODE || '')
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean);
  const required = codes.length > 0;
  const legacyAllowed = process.env.ALLOW_LEGACY_CONFIG !== undefined ? truthy(process.env.ALLOW_LEGACY_CONFIG) : !required;
  return { codes, required, legacyAllowed };
}

export function checkAccessCode(code) {
  const { codes, required } = accessPolicy();
  if (!required) return true;
  const got = Buffer.from(String(code || ''));
  return codes.some((c) => {
    const want = Buffer.from(c);
    return want.length === got.length && crypto.timingSafeEqual(want, got);
  });
}

// Install token: "c_<id>" (database only, older installs) or
// "c_<id>.<iv>.<tag>.<body>": the encrypted settings travel inside the link,
// so an install keeps working even if the server loses its database (free
// hosting that wipes the disk on restart). The database copy, when present,
// wins: it holds later edits and revocations.
const TOKEN_RE = /^(c_[A-Za-z0-9_-]{22})(?:\.([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+))?$/;

export function parseToken(token) {
  const m = TOKEN_RE.exec(String(token || ''));
  return m ? { id: m[1], embedded: m[2] || null } : null;
}

function makeToken(id, cfg, editHash) {
  return `${id}.${encrypt({ c: cfg, p: editHash || null }, id).slice(3)}`;
}

function storedRaw(token) {
  const t = parseToken(token);
  if (!t) return null;
  const db = getDbSafe();
  const row = db ? db.configs.get(t.id) : null;
  if (row) {
    if (row.revoked) return null;
    try {
      return { id: t.id, row, raw: decrypt(row.blob, t.id) };
    } catch {
      return null;
    }
  }
  if (!t.embedded) return null;
  try {
    const payload = decrypt(`v1.${t.embedded}`, t.id);
    return { id: t.id, row: { editHash: payload.p || null, embeddedOnly: true }, raw: payload.c };
  } catch {
    return null;
  }
}

/** Resolve the {config} URL segment. Returns { cfg, token, stored } or null. */
export function resolveConfig(token) {
  if (!token) return null;
  if (parseToken(token)) {
    const hit = storedRaw(token);
    if (!hit) return null;
    const db = getDbSafe();
    const now = Date.now();
    if (db && !hit.row.embeddedOnly && (!hit.row.lastUsedAt || now - hit.row.lastUsedAt > 60 * 60_000)) {
      try {
        db.configs.touch(hit.id, now);
      } catch {
        // best effort
      }
    }
    return { cfg: normalizeConfig(hit.raw), token, stored: true };
  }
  if (!accessPolicy().legacyAllowed) return null;
  const cfg = decodeConfig(token);
  return cfg ? { cfg, token, stored: false } : null;
}

export function createStoredConfig(raw, { editPassword, accessCode, ownerUserId } = {}) {
  if (!ownerUserId && !checkAccessCode(accessCode)) throw new ConfigError('Wrong access code', 403);
  const cfg = normalizeConfig({ ...raw, ...(ownerUserId ? { ownerUserId } : {}) });
  if (!isUsable(cfg)) throw new ConfigError('Pick a provider and enter its API key');
  validate(cfg);
  if (editPassword && String(editPassword).length < 6) throw new ConfigError('Edit password must be at least 6 characters');
  const id = newId();
  const editHash = editPassword ? hashPassword(editPassword) : null;
  saveRow(id, cfg, editHash);
  return { id, token: makeToken(id, cfg, editHash) };
}

/** Best effort: the link itself carries the settings, so a database failure is not fatal. */
function saveRow(id, cfg, editHash) {
  const db = getDbSafe();
  if (!db) return;
  try {
    if (db.configs.get(id)) db.configs.update(id, encrypt(cfg, id));
    else db.configs.insert(id, encrypt(cfg, id), editHash, Date.now(), cfg.ownerUserId || null);
  } catch {
    // ignore
  }
}

function authorize(token, editPassword) {
  if (!parseToken(token)) throw new ConfigError('Unknown config', 404);
  const hit = storedRaw(token);
  if (!hit) throw new ConfigError('Unknown config', 404);
  if (!hit.row.editHash) throw new ConfigError('This install has no edit password. Create a new install instead.', 403);
  if (!verifyPassword(editPassword, hit.row.editHash)) throw new ConfigError('Wrong edit password', 403);
  return hit;
}

/** Settings for the edit form. The debrid key comes back masked. */
export function readForEdit(id, editPassword) {
  const { raw } = authorize(id, editPassword);
  return normalizeConfig(raw);
}

/** Update in place: the installed addon URL stays the same. A masked or empty key keeps the old one. */
function mergePreservedSecrets(raw, prevRaw) {
  const next = { ...raw };
  if (prevRaw.ownerUserId) next.ownerUserId = prevRaw.ownerUserId;
  if (!next.providerKey || isMasked(next.providerKey)) next.providerKey = prevRaw.providerKey;
  if (next.proxyPassword === undefined || isMasked(next.proxyPassword)) next.proxyPassword = prevRaw.proxyPassword || '';
  if (Array.isArray(next.extraProviders)) {
    const old = Array.isArray(prevRaw.extraProviders) ? prevRaw.extraProviders : [];
    next.extraProviders = next.extraProviders.map((e) => {
      if (e && (!e.providerKey || isMasked(e.providerKey))) {
        const prev = old.find((o) => o.provider === e.provider);
        return { ...e, providerKey: prev ? prev.providerKey : '' };
      }
      return e;
    });
  }
  if (Array.isArray(next.userNewznab)) {
    const old = Array.isArray(prevRaw.userNewznab) ? prevRaw.userNewznab : [];
    next.userNewznab = next.userNewznab.map((e) => {
      if (!e || typeof e !== 'object') return e;
      if (!e.apiKey || isMasked(e.apiKey)) {
        const cleanUrl = safeHttpUrl(e.url);
        const prev = old.find((o) => safeHttpUrl(o?.url) === cleanUrl);
        return { ...e, apiKey: prev ? prev.apiKey : '' };
      }
      return e;
    });
  }
  return next;
}

export function updateStoredConfig(id, raw, editPassword) {
  const hit = authorize(id, editPassword);
  const cfg = normalizeConfig(mergePreservedSecrets(raw, hit.raw));
  if (!isUsable(cfg)) throw new ConfigError('Pick a provider and enter its API key');
  validate(cfg);
  saveRow(hit.id, cfg, hit.row.editHash);
  return { cfg, id: hit.id, token: makeToken(hit.id, cfg, hit.row.editHash) };
}

export function revokeStoredConfig(token, editPassword) {
  const hit = authorize(token, editPassword);
  const db = getDbSafe();
  if (!db) throw new ConfigError('Removing an install needs the server database, which is not available', 503);
  if (!db.configs.get(hit.id)) db.configs.insert(hit.id, encrypt(hit.raw, hit.id), hit.row.editHash, Date.now(), hit.raw.ownerUserId || null);
  db.configs.revoke(hit.id);
}

function authorizeOwner(token, userId) {
  const t = parseToken(token);
  if (!t || !userId) throw new ConfigError('Config not found', 404);
  const db = getDbSafe();
  if (!db) throw new ConfigError('Database unavailable', 503);
  const row = db.configs.get(t.id);
  if (!row || row.revoked) throw new ConfigError('Config not found', 404);
  let raw;
  try {
    raw = decrypt(row.blob, t.id);
  } catch {
    throw new ConfigError('Config not found', 404);
  }
  if (row.userId !== userId && raw?.ownerUserId !== userId) {
    throw new ConfigError('You do not own this config', 403);
  }
  return { id: t.id, row, raw };
}

/** Safe summaries of active configs owned by userId (no secrets). */
export function listUserConfigs(userId) {
  const db = getDbSafe();
  if (!db || !userId) return [];
  const rows = db.configs.listByUser(userId);
  const out = [];
  for (const row of rows) {
    try {
      const cfg = normalizeConfig(decrypt(row.blob, row.id));
      out.push({
        id: row.id,
        provider: cfg.provider,
        disableUncached: cfg.disableUncached,
        preferredLang: cfg.preferredLang,
        userNewznabCount: (cfg.userNewznab || []).length,
        enableCatalog: cfg.enableCatalog,
        enableDiscoveryCatalogs: cfg.enableDiscoveryCatalogs,
        tmdbCatalogsCount: (cfg.tmdbCatalogs || []).length,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        lastUsedAt: row.lastUsedAt,
      });
    } catch {
      // skip unreadable rows
    }
  }
  return out;
}

export function readOwnedConfig(id, userId) {
  const { raw } = authorizeOwner(id, userId);
  return normalizeConfig(raw);
}

export function updateOwnedConfig(id, raw, userId) {
  const hit = authorizeOwner(id, userId);
  const cfg = normalizeConfig(mergePreservedSecrets(raw, hit.raw));
  if (!isUsable(cfg)) throw new ConfigError('Pick a provider and enter its API key');
  validate(cfg);
  saveRow(hit.id, cfg, hit.row.editHash);
  return { cfg, id: hit.id, token: makeToken(hit.id, cfg, hit.row.editHash) };
}

export function revokeOwnedConfig(id, userId) {
  const hit = authorizeOwner(id, userId);
  const db = getDbSafe();
  db.configs.revoke(hit.id);
}
