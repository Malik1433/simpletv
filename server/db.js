// Persistent storage on SQLite (Node's built-in node:sqlite, no native build step).
//
// One database file (DB_PATH, default data/simpletv.db) in WAL mode. Schema changes
// are numbered migrations below; each runs once, in order, inside a transaction.
// Tests open ':memory:'.

import fs from 'node:fs';
import path from 'node:path';
// Loaded lazily: on a Node without node:sqlite (older than 22.13, or 22.5-22.12
// without --experimental-sqlite) the server must still start and serve links,
// only without the cache. A static import would crash it at boot.
function loadSqlite() {
  const mod = typeof process.getBuiltinModule === 'function' ? process.getBuiltinModule('node:sqlite') : undefined;
  if (!mod?.DatabaseSync) throw new Error(`node:sqlite is not available in Node ${process.version} (needs 22.13 or newer)`);
  return mod.DatabaseSync;
}

// Append only. Never edit a migration that has shipped: add a new one.
export const MIGRATIONS = [
  // 1: torrents found per Stremio id, their files, and per-user debrid cache status.
  `
  CREATE TABLE torrents (
    info_hash  TEXT PRIMARY KEY,
    title      TEXT NOT NULL,
    size       INTEGER NOT NULL DEFAULT 0,
    seeders    INTEGER NOT NULL DEFAULT 0,
    source     TEXT NOT NULL,
    first_seen INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE stremid_hashes (
    strem_id   TEXT NOT NULL,
    info_hash  TEXT NOT NULL REFERENCES torrents(info_hash) ON DELETE CASCADE,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (strem_id, info_hash)
  );
  CREATE INDEX stremid_hashes_hash ON stremid_hashes(info_hash);
  CREATE TABLE torrent_files (
    info_hash TEXT NOT NULL REFERENCES torrents(info_hash) ON DELETE CASCADE,
    file_id   INTEGER NOT NULL,
    name      TEXT NOT NULL,
    path      TEXT NOT NULL,
    size      INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (info_hash, file_id)
  );
  CREATE TABLE cache_status (
    store      TEXT NOT NULL,
    user_tag   TEXT NOT NULL,
    info_hash  TEXT NOT NULL,
    cached     INTEGER NOT NULL,
    checked_at INTEGER NOT NULL,
    PRIMARY KEY (store, user_tag, info_hash)
  );
  CREATE TABLE scrape_log (
    strem_id   TEXT PRIMARY KEY,
    scraped_at INTEGER NOT NULL,
    found      INTEGER NOT NULL DEFAULT 0,
    hits       INTEGER NOT NULL DEFAULT 0
  );
  `,
  // 2: encrypted stored configs (install URL carries only the id).
  `
  CREATE TABLE configs (
    id           TEXT PRIMARY KEY,
    blob         TEXT NOT NULL,
    edit_hash    TEXT,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL,
    last_used_at INTEGER,
    revoked      INTEGER NOT NULL DEFAULT 0
  );
  `,
  // 3: one pack can advertise a different filename for each episode.
  // Existing links still use the global title until that ID is refreshed.
  `
  ALTER TABLE stremid_hashes ADD COLUMN release_title TEXT;
  `,
  // 4: compact public title and episode index. No provider data.
  `
  CREATE TABLE title_index (
    content_key TEXT PRIMARY KEY, payload TEXT NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX title_age ON title_index(updated_at);
  `,
  // 5: public audio claims belong to the requested episode, not the entire pack.
  'ALTER TABLE stremid_hashes ADD COLUMN audio_labels TEXT;',
  // 6: user accounts, sessions, subscriptions, API keys, payment webhooks, invite codes.
  `
  CREATE TABLE users (
    id            TEXT PRIMARY KEY,
    email         TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role          TEXT NOT NULL DEFAULT 'user',
    created_at    INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX sessions_user ON sessions(user_id);
  CREATE TABLE subscriptions (
    user_id         TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    plan            TEXT NOT NULL,
    status          TEXT NOT NULL,
    expires_at      INTEGER,
    provider        TEXT,
    customer_id     TEXT,
    external_sub_id TEXT,
    updated_at      INTEGER NOT NULL
  );
  CREATE TABLE api_keys (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key_hash   TEXT UNIQUE NOT NULL,
    key_prefix TEXT NOT NULL,
    revoked    INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX api_keys_user ON api_keys(user_id);
  CREATE TABLE payment_events (
    event_id   TEXT PRIMARY KEY,
    provider   TEXT NOT NULL,
    user_id    TEXT,
    payload    TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE invite_codes (
    code       TEXT PRIMARY KEY,
    plan       TEXT NOT NULL,
    days       INTEGER,
    max_uses   INTEGER NOT NULL DEFAULT 1,
    uses       INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  `,
  // 7: encrypted server-wide settings managed from the admin panel (e.g. payment gateway keys).
  `
  CREATE TABLE app_settings (
    key        TEXT PRIMARY KEY,
    blob       TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  `,
  // 8: persist per-episode pack_title (releaseTitle) and track configs.user_id for GDPR delete/revoke.
  `
  ALTER TABLE stremid_hashes ADD COLUMN pack_title TEXT;
  ALTER TABLE configs ADD COLUMN user_id TEXT;
  CREATE INDEX configs_user ON configs(user_id);
  `,
];

function migrate(db) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
  const row = db.prepare('SELECT version FROM schema_version').get();
  let version = row ? row.version : 0;
  if (!row) db.prepare('INSERT INTO schema_version (version) VALUES (0)').run();
  for (; version < MIGRATIONS.length; version++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[version]);
      db.prepare('UPDATE schema_version SET version = ?').run(version + 1);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw new Error(`Migration ${version + 1} failed: ${err.message}`);
    }
  }
  return version;
}

function transaction(db, fn) {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** Open (and migrate) a database. Returns the repositories the app uses. */
export function openDb(file = process.env.DB_PATH || 'data/simpletv.db') {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new (loadSqlite())(file);
  db.exec('PRAGMA foreign_keys = ON');
  if (file !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA synchronous = NORMAL');
    db.exec('PRAGMA busy_timeout = 5000');
  }
  const version = migrate(db);

  const upsertTorrent = db.prepare(`
    INSERT INTO torrents (info_hash, title, size, seeders, source, first_seen, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(info_hash) DO UPDATE SET
      title = excluded.title, size = MAX(torrents.size, excluded.size),
      seeders = excluded.seeders, source = excluded.source, updated_at = excluded.updated_at`);
  const link = db.prepare(`
    INSERT INTO stremid_hashes (strem_id, info_hash, updated_at, release_title, audio_labels, pack_title) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(strem_id, info_hash) DO UPDATE SET updated_at = excluded.updated_at, release_title = excluded.release_title, audio_labels = excluded.audio_labels, pack_title = excluded.pack_title`);
  const listByStremId = db.prepare(`
    SELECT t.info_hash, COALESCE(s.release_title, t.title) AS title, t.size, t.seeders, t.source, s.updated_at, s.audio_labels, s.pack_title
    FROM stremid_hashes s JOIN torrents t ON t.info_hash = s.info_hash
    WHERE s.strem_id = ? AND s.updated_at >= ?`);
  const delFiles = db.prepare('DELETE FROM torrent_files WHERE info_hash = ?');
  const insFile = db.prepare('INSERT INTO torrent_files (info_hash, file_id, name, path, size) VALUES (?, ?, ?, ?, ?)');
  const getFiles = db.prepare('SELECT file_id, name, path, size FROM torrent_files WHERE info_hash = ? ORDER BY file_id');
  const setCache = db.prepare(`
    INSERT INTO cache_status (store, user_tag, info_hash, cached, checked_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(store, user_tag, info_hash) DO UPDATE SET cached = excluded.cached, checked_at = excluded.checked_at`);
  const getCache = db.prepare('SELECT cached, checked_at FROM cache_status WHERE store = ? AND user_tag = ? AND info_hash = ?');
  const logScrape = db.prepare(`
    INSERT INTO scrape_log (strem_id, scraped_at, found, hits) VALUES (?, ?, ?, 1)
    ON CONFLICT(strem_id) DO UPDATE SET scraped_at = excluded.scraped_at, found = excluded.found, hits = scrape_log.hits + 1`);
  const hitScrape = db.prepare(`
    INSERT INTO scrape_log (strem_id, scraped_at, found, hits) VALUES (?, 0, 0, 1)
    ON CONFLICT(strem_id) DO UPDATE SET hits = scrape_log.hits + 1`);
  const getScrape = db.prepare('SELECT scraped_at, found, hits FROM scrape_log WHERE strem_id = ?');
  const popular = db.prepare('SELECT strem_id, scraped_at, hits FROM scrape_log WHERE scraped_at < ? ORDER BY hits DESC LIMIT ?');

  const readTitle = db.prepare('SELECT payload, updated_at FROM title_index WHERE content_key=?');
  const writeTitle = db.prepare('INSERT OR REPLACE INTO title_index VALUES (?,?,?)');
  const trimTitles = db.prepare('DELETE FROM title_index WHERE content_key IN (SELECT content_key FROM title_index ORDER BY updated_at DESC LIMIT -1 OFFSET 5000)');
  let writes = 0;
  const insConfig = db.prepare('INSERT INTO configs (id, blob, edit_hash, created_at, updated_at, user_id) VALUES (?, ?, ?, ?, ?, ?)');
  const getConfig = db.prepare('SELECT id, blob, edit_hash, revoked, created_at, updated_at, last_used_at, user_id FROM configs WHERE id = ?');
  const listConfigsByUser = db.prepare('SELECT id, blob, edit_hash, created_at, updated_at, last_used_at, user_id FROM configs WHERE user_id = ? AND revoked = 0 ORDER BY updated_at DESC LIMIT 20');
  const updConfig = db.prepare('UPDATE configs SET blob = ?, updated_at = ? WHERE id = ? AND revoked = 0');
  const revokeConfig = db.prepare('UPDATE configs SET revoked = 1, blob = \'\', updated_at = ? WHERE id = ?');
  const touchConfig = db.prepare('UPDATE configs SET last_used_at = ? WHERE id = ?');
  const countConfigs = db.prepare('SELECT COUNT(*) AS n FROM configs WHERE revoked = 0');

  return {
    raw: db,
    version,
    close: () => db.close(),

    titles: {
      get(key) {
        const row = readTitle.get(key);
        return row && { meta: JSON.parse(row.payload), at: row.updated_at };
      },
      put(key, meta, at = Date.now()) {
        const payload = JSON.stringify(meta);
        if (Buffer.byteLength(payload) > 128 * 1024) return;
        writeTitle.run(key, payload, at);
        if (++writes % 64 === 0) trimTitles.run();
      },
    },

    torrents: {
      /** Save the torrents found for a Stremio id (shared by every user: public sources only). */
      saveForStremId(stremId, torrents, now = Date.now()) {
        transaction(db, () => {
          for (const t of torrents) {
            upsertTorrent.run(t.infoHash, t.title || '', t.size || 0, t.seeders || 0, t.source || '', now, now);
            link.run(stremId, t.infoHash, now, t.title || '', t.audioLabels?.join(',') || null, t.releaseTitle || null);
          }
        });
      },
      /** Torrents linked to a Stremio id and refreshed within maxAgeMs. */
      listForStremId(stremId, { maxAgeMs = Infinity, now = Date.now() } = {}) {
        const since = Number.isFinite(maxAgeMs) ? now - maxAgeMs : 0;
        return listByStremId.all(stremId, since).map((r) => ({
          infoHash: r.info_hash,
          title: r.title,
          ...(r.pack_title ? { releaseTitle: r.pack_title } : {}),
          ...(r.audio_labels ? { audioLabels: r.audio_labels.split(',') } : {}),
          size: r.size,
          seeders: r.seeders,
          source: r.source,
          updatedAt: r.updated_at,
        }));
      },
    },

    files: {
      save(infoHash, files) {
        transaction(db, () => {
          delFiles.run(infoHash);
          files.forEach((f, i) => insFile.run(infoHash, f.id ?? i, f.name || '', f.path || f.name || '', f.size || 0));
        });
      },
      get(infoHash) {
        const rows = getFiles.all(infoHash);
        return rows.length ? rows.map((r) => ({ id: r.file_id, name: r.name, path: r.path, size: r.size })) : null;
      },
    },

    /** Cache status is per store AND per user: a TorBox answer for one key is never shown to another. */
    cache: {
      set(store, userTag, entries, now = Date.now()) {
        transaction(db, () => {
          for (const [hash, cached] of entries) {
            if (cached === null || cached === undefined) continue;
            setCache.run(store, userTag, hash, cached ? 1 : 0, now);
          }
        });
      },
      get(store, userTag, hashes, { maxAgeMs = Infinity, now = Date.now() } = {}) {
        const out = new Map();
        for (const h of hashes) {
          const r = getCache.get(store, userTag, h);
          if (r && now - r.checked_at <= maxAgeMs) out.set(h, { cached: Boolean(r.cached), checkedAt: r.checked_at });
        }
        return out;
      },
    },

    configs: {
      insert(id, blob, editHash, now = Date.now(), userId = null) {
        insConfig.run(id, blob, editHash || null, now, now, userId || null);
      },
      get(id) {
        const r = getConfig.get(id);
        return r ? { id: r.id, blob: r.blob, editHash: r.edit_hash, revoked: Boolean(r.revoked), createdAt: r.created_at, updatedAt: r.updated_at, lastUsedAt: r.last_used_at, userId: r.user_id || null } : null;
      },
      listByUser(userId) {
        return listConfigsByUser.all(userId).map((r) => ({
          id: r.id,
          blob: r.blob,
          editHash: r.edit_hash,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
          lastUsedAt: r.last_used_at,
          userId: r.user_id || null,
        }));
      },
      update(id, blob, now = Date.now()) {
        return updConfig.run(blob, now, id).changes > 0;
      },
      revoke(id, now = Date.now()) {
        revokeConfig.run(now, id);
      },
      touch(id, now = Date.now()) {
        touchConfig.run(now, id);
      },
      count: () => countConfigs.get().n,
    },

    scrapes: {
      /** A live scrape finished (also counts as a request). */
      record(stremId, found, now = Date.now()) {
        logScrape.run(stremId, now, found);
      },
      /** A request that was answered without scraping. */
      hit(stremId) {
        hitScrape.run(stremId);
      },
      get(stremId) {
        const r = getScrape.get(stremId);
        return r ? { scrapedAt: r.scraped_at, found: r.found, hits: r.hits } : null;
      },
      /** Most requested ids whose last scrape is older than staleMs (for background refresh). */
      stalePopular({ staleMs, limit = 20, now = Date.now() }) {
        return popular.all(now - staleMs, limit).map((r) => ({ stremId: r.strem_id, scrapedAt: r.scraped_at, hits: r.hits }));
      },
    },

    users: {
      create(id, email, passwordHash, role = 'user', now = Date.now()) {
        db.prepare('INSERT INTO users (id, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)').run(id, email.toLowerCase(), passwordHash, role, now);
      },
      getByEmail(email) {
        return db.prepare('SELECT id, email, password_hash AS passwordHash, role, created_at AS createdAt FROM users WHERE email = ?').get(email.toLowerCase()) || null;
      },
      getById(id) {
        return db.prepare('SELECT id, email, role, created_at AS createdAt FROM users WHERE id = ?').get(id) || null;
      },
      getWithPasswordById(id) {
        return db.prepare('SELECT id, email, password_hash AS passwordHash, role, created_at AS createdAt FROM users WHERE id = ?').get(id) || null;
      },
      deleteById(id) {
        return transaction(db, () => {
          db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
          db.prepare('DELETE FROM api_keys WHERE user_id = ?').run(id);
          db.prepare('DELETE FROM subscriptions WHERE user_id = ?').run(id);
          db.prepare('UPDATE payment_events SET user_id = NULL, payload = NULL WHERE user_id = ?').run(id);
          db.prepare("UPDATE configs SET revoked = 1, blob = '', user_id = NULL, updated_at = ? WHERE user_id = ?").run(Date.now(), id);
          return db.prepare('DELETE FROM users WHERE id = ?').run(id).changes > 0;
        });
      },
      listWithSubs(limit = 100) {
        return db.prepare(`
          SELECT u.id, u.email, u.role, u.created_at AS createdAt,
                 s.plan, s.status, s.expires_at AS expiresAt, s.provider, s.updated_at AS subUpdatedAt,
                 (SELECT key_prefix FROM api_keys k WHERE k.user_id = u.id AND k.revoked = 0 ORDER BY k.created_at DESC LIMIT 1) AS keyPrefix
          FROM users u LEFT JOIN subscriptions s ON s.user_id = u.id
          ORDER BY u.created_at DESC LIMIT ?
        `).all(limit);
      },
    },

    sessions: {
      create(tokenHash, userId, expiresAt, now = Date.now()) {
        db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').run(tokenHash, userId, expiresAt, now);
      },
      get(tokenHash, now = Date.now()) {
        return db.prepare('SELECT s.user_id AS userId, s.expires_at AS expiresAt, u.email, u.role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?').get(tokenHash, now) || null;
      },
      remove(tokenHash) {
        db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      },
      pruneExpired(now = Date.now()) {
        return db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now).changes;
      },
    },

    subscriptions: {
      get(userId) {
        return db.prepare('SELECT user_id AS userId, plan, status, expires_at AS expiresAt, provider, customer_id AS customerId, external_sub_id AS externalSubId, updated_at AS updatedAt FROM subscriptions WHERE user_id = ?').get(userId) || null;
      },
      upsert({ userId, plan, status, expiresAt = null, provider = 'manual', customerId = null, externalSubId = null, now = Date.now() }) {
        db.prepare(`
          INSERT INTO subscriptions (user_id, plan, status, expires_at, provider, customer_id, external_sub_id, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET
            plan = excluded.plan, status = excluded.status, expires_at = excluded.expires_at,
            provider = COALESCE(excluded.provider, subscriptions.provider),
            customer_id = COALESCE(excluded.customer_id, subscriptions.customer_id),
            external_sub_id = COALESCE(excluded.external_sub_id, subscriptions.external_sub_id),
            updated_at = excluded.updated_at
        `).run(userId, plan, status, expiresAt, provider, customerId, externalSubId, now);
      },
    },

    apiKeys: {
      rotate(id, userId, keyHash, keyPrefix, now = Date.now()) {
        return transaction(db, () => {
          db.prepare('UPDATE api_keys SET revoked = 1 WHERE user_id = ? AND revoked = 0').run(userId);
          db.prepare('INSERT INTO api_keys (id, user_id, key_hash, key_prefix, revoked, created_at) VALUES (?, ?, ?, ?, 0, ?)').run(id, userId, keyHash, keyPrefix, now);
        });
      },
      getActiveForUser(userId) {
        return db.prepare('SELECT id, key_prefix AS keyPrefix, created_at AS createdAt FROM api_keys WHERE user_id = ? AND revoked = 0 ORDER BY created_at DESC LIMIT 1').get(userId) || null;
      },
      listForUser(userId) {
        return db.prepare('SELECT id, key_prefix AS keyPrefix, revoked, created_at AS createdAt FROM api_keys WHERE user_id = ? ORDER BY created_at DESC').all(userId);
      },
      lookup(keyHash) {
        return db.prepare(`
          SELECT k.id, k.user_id AS userId, k.revoked, s.plan, s.status, s.expires_at AS expiresAt
          FROM api_keys k LEFT JOIN subscriptions s ON s.user_id = k.user_id
          WHERE k.key_hash = ?
        `).get(keyHash) || null;
      },
    },

    paymentEvents: {
      recordOnce(eventId, provider, userId, payload, now = Date.now()) {
        const res = db.prepare('INSERT OR IGNORE INTO payment_events (event_id, provider, user_id, payload, created_at) VALUES (?, ?, ?, ?, ?)').run(eventId, provider, userId || null, payload ? JSON.stringify(payload) : null, now);
        return res.changes > 0;
      },
      listRecent(limit = 30) {
        return db.prepare('SELECT event_id AS eventId, provider, user_id AS userId, created_at AS createdAt FROM payment_events ORDER BY created_at DESC LIMIT ?').all(limit);
      },
      listForUser(userId) {
        return db.prepare('SELECT event_id AS eventId, provider, created_at AS createdAt FROM payment_events WHERE user_id = ? ORDER BY created_at DESC').all(userId);
      },
      pruneOlderThan(cutoffMs) {
        return db.prepare('DELETE FROM payment_events WHERE created_at < ?').run(cutoffMs).changes;
      },
    },

    invites: {
      create(code, plan, days = 365, maxUses = 1, now = Date.now()) {
        db.prepare('INSERT INTO invite_codes (code, plan, days, max_uses, uses, created_at) VALUES (?, ?, ?, ?, 0, ?)').run(code, plan, days, maxUses, now);
      },
      redeem(code) {
        return transaction(db, () => {
          const row = db.prepare('SELECT code, plan, days, max_uses AS maxUses, uses FROM invite_codes WHERE code = ?').get(code);
          if (!row || row.uses >= row.maxUses) return null;
          db.prepare('UPDATE invite_codes SET uses = uses + 1 WHERE code = ?').run(code);
          return row;
        });
      },
      list(limit = 50) {
        return db.prepare('SELECT code, plan, days, max_uses AS maxUses, uses, created_at AS createdAt FROM invite_codes ORDER BY created_at DESC LIMIT ?').all(limit);
      },
    },

    settings: {
      get(key) {
        return db.prepare('SELECT blob, updated_at AS updatedAt FROM app_settings WHERE key = ?').get(key) || null;
      },
      set(key, blob, now = Date.now()) {
        db.prepare(`
          INSERT INTO app_settings (key, blob, updated_at) VALUES (?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET blob = excluded.blob, updated_at = excluded.updated_at
        `).run(key, blob, now);
      },
      remove(key) {
        db.prepare('DELETE FROM app_settings WHERE key = ?').run(key);
      },
    },
  };
}

let shared = null;
/** The app-wide database, opened on first use. */
export function getDb() {
  if (!shared) shared = openDb();
  return shared;
}

let dbBroken = false;
/**
 * The database, or null if it can't be opened (read-only disk, old Node
 * without node:sqlite...). Stream lookups use this so a database problem
 * never stops links from showing: they just run without the cache.
 */
export function getDbSafe() {
  if (dbBroken) return null;
  try {
    return getDb();
  } catch (err) {
    dbBroken = true;
    console.error('[db] unavailable, running without the cache:', err.message);
    return null;
  }
}
