// Turns the {config} segment of an addon URL into settings, and manages stored configs.
//   c_<22 chars>  -> stored, encrypted config (preferred; the URL holds no key)
//   eyJ...        -> legacy Debridio-style base64 JSON (allowed unless policy forbids)

import crypto from 'node:crypto';
import { getDb } from './db.js';
import { decodeConfig, normalizeConfig, isUsable } from './config.js';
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
import { ID_RE, newId, encrypt, decrypt, hashPassword, verifyPassword, isMasked } from './secure-config.js';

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

function storedRaw(id) {
  const row = getDb().configs.get(id);
  if (!row || row.revoked) return null;
  try {
    return { row, raw: decrypt(row.blob, id) };
  } catch {
    return null;
  }
}

/** Resolve the {config} URL segment. Returns { cfg, token, stored } or null. */
export function resolveConfig(token) {
  if (!token) return null;
  if (ID_RE.test(token)) {
    const hit = storedRaw(token);
    if (!hit) return null;
    const db = getDb();
    const now = Date.now();
    if (!hit.row.lastUsedAt || now - hit.row.lastUsedAt > 60 * 60_000) db.configs.touch(token, now);
    return { cfg: normalizeConfig(hit.raw), token, stored: true };
  }
  if (!accessPolicy().legacyAllowed) return null;
  const cfg = decodeConfig(token);
  return cfg ? { cfg, token, stored: false } : null;
}

export function createStoredConfig(raw, { editPassword, accessCode } = {}) {
  if (!checkAccessCode(accessCode)) throw new ConfigError('Wrong access code', 403);
  const cfg = normalizeConfig(raw);
  if (!isUsable(cfg)) throw new ConfigError('Pick a provider and enter its API key');
  validate(cfg);
  if (editPassword && String(editPassword).length < 6) throw new ConfigError('Edit password must be at least 6 characters');
  const id = newId();
  getDb().configs.insert(id, encrypt(cfg, id), editPassword ? hashPassword(editPassword) : null);
  return id;
}

function authorize(id, editPassword) {
  if (!ID_RE.test(id)) throw new ConfigError('Unknown config', 404);
  const hit = storedRaw(id);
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
export function updateStoredConfig(id, raw, editPassword) {
  const hit = authorize(id, editPassword);
  const next = { ...raw };
  if (!next.providerKey || isMasked(next.providerKey)) next.providerKey = hit.raw.providerKey;
  if (Array.isArray(next.extraProviders)) {
    const old = Array.isArray(hit.raw.extraProviders) ? hit.raw.extraProviders : [];
    next.extraProviders = next.extraProviders.map((e) => {
      if (e && (!e.providerKey || isMasked(e.providerKey))) {
        const prev = old.find((o) => o.provider === e.provider);
        return { ...e, providerKey: prev ? prev.providerKey : '' };
      }
      return e;
    });
  }
  const cfg = normalizeConfig(next);
  if (!isUsable(cfg)) throw new ConfigError('Pick a provider and enter its API key');
  validate(cfg);
  getDb().configs.update(id, encrypt(cfg, id));
  return cfg;
}

export function revokeStoredConfig(id, editPassword) {
  authorize(id, editPassword);
  getDb().configs.revoke(id);
}
