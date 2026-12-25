// Stored configs: the user's settings (with their debrid key) are encrypted with
// AES-256-GCM and saved under a random 128-bit id. The install URL carries only
// the id ("c_" + 22 url-safe chars), so the debrid key never appears in a URL.
//
// Server key: CONFIG_SECRET env var (any long random string), or a random key
// generated once and kept next to the database (secret.key).

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const ID_RE = /^c_[A-Za-z0-9_-]{22}$/;

let cachedKey = null;

export function _resetServerKeyCache() {
  cachedKey = null;
}

export function serverKey() {
  if (cachedKey) return cachedKey;
  if (process.env.CONFIG_SECRET) {
    const raw = process.env.CONFIG_SECRET.trim();
    if (raw.startsWith('base64:')) {
      const buf = Buffer.from(raw.slice(7), 'base64');
      if (buf.length !== 32) {
        throw new Error(`CONFIG_SECRET with base64: prefix must decode to 32 bytes (got ${buf.length})`);
      }
      cachedKey = buf;
      return cachedKey;
    }
    cachedKey = crypto.createHash('sha256').update(raw).digest();
    return cachedKey;
  }
  const dbPath = process.env.DB_PATH || 'data/simpletv.db';
  if (dbPath === ':memory:') {
    cachedKey = crypto.randomBytes(32);
    return cachedKey;
  }
  const file = path.join(path.dirname(path.resolve(dbPath)), 'secret.key');
  if (fs.existsSync(file)) {
    cachedKey = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
  } else {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    cachedKey = crypto.randomBytes(32);
    fs.writeFileSync(file, cachedKey.toString('base64'), { mode: 0o600 });
  }
  return cachedKey;
}

export function newId() {
  return `c_${crypto.randomBytes(16).toString('base64url')}`;
}

/** Encrypt a JSON value. The id is bound as associated data so rows can't be swapped. */
export function encrypt(value, id, key = serverKey()) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(id));
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return `v1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${body.toString('base64url')}`;
}

export function decrypt(blob, id, key = serverKey()) {
  const [v, iv, tag, body] = String(blob).split('.');
  if (v !== 'v1') throw new Error('Unknown config format');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  decipher.setAAD(Buffer.from(id));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8'));
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 32);
  return `s1.${salt.toString('base64url')}.${hash.toString('base64url')}`;
}

export function verifyPassword(password, stored) {
  if (!stored || !password) return false;
  const [v, salt, hash] = String(stored).split('.');
  if (v !== 's1') return false;
  const got = crypto.scryptSync(String(password), Buffer.from(salt, 'base64url'), 32);
  const want = Buffer.from(hash, 'base64url');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/** Show the last 4 characters only, e.g. for the edit form. */
export function maskKey(key) {
  const k = String(key || '');
  return k.length > 4 ? `${'•'.repeat(8)}${k.slice(-4)}` : k ? '•'.repeat(8) : '';
}

export const isMasked = (s) => typeof s === 'string' && s.startsWith('•');
