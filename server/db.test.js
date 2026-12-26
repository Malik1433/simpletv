import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, MIGRATIONS } from './db.js';
import { hash } from './test/fetch-mock.js';

test('migrations run once and the version is recorded', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simpletv-db-'));
  const file = path.join(dir, 'nested', 'test.db');
  const a = openDb(file);
  assert.equal(a.version, MIGRATIONS.length);
  assert.equal(a.raw.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
  a.torrents.saveForStremId('tt1', [{ infoHash: hash('a'), title: 'A', size: 1, seeders: 1, source: 'X' }]);
  a.close();
  const b = openDb(file);
  assert.equal(b.version, MIGRATIONS.length);
  assert.equal(b.torrents.listForStremId('tt1').length, 1, 'data survives a restart');
  b.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('torrents: upsert per Stremio id, keep the larger size, filter by age', () => {
  const db = openDb(':memory:');
  db.torrents.saveForStremId('tt2:1:1', [{ infoHash: hash('a'), title: 'Old', size: 100, seeders: 1, source: 'TPB' }], 1000);
  db.torrents.saveForStremId('tt2:1:1', [{ infoHash: hash('a'), title: 'New', size: 50, seeders: 9, source: 'Knaben' }], 5000);
  db.torrents.saveForStremId('tt2:1:2', [{ infoHash: hash('b'), title: 'Other', size: 1, seeders: 1, source: 'TPB' }], 5000);
  const [row] = db.torrents.listForStremId('tt2:1:1');
  assert.deepEqual(row, { infoHash: hash('a'), title: 'New', size: 100, seeders: 9, source: 'Knaben', updatedAt: 5000 });
  assert.equal(db.torrents.listForStremId('tt2:1:1', { maxAgeMs: 1000, now: 7000 }).length, 0);
  assert.equal(db.torrents.listForStremId('tt2:1:1', { maxAgeMs: 3000, now: 7000 }).length, 1);
});

test('files: replace and read back', () => {
  const db = openDb(':memory:');
  db.torrents.saveForStremId('tt3', [{ infoHash: hash('c'), title: 'C', source: 'X' }]);
  assert.equal(db.files.get(hash('c')), null);
  db.files.save(hash('c'), [{ id: 4, name: 'a.mkv', path: 'F/a.mkv', size: 10 }, { id: 5, name: 'b.mkv', size: 20 }]);
  db.files.save(hash('c'), [{ id: 4, name: 'a.mkv', path: 'F/a.mkv', size: 10 }]);
  assert.deepEqual(db.files.get(hash('c')), [{ id: 4, name: 'a.mkv', path: 'F/a.mkv', size: 10 }]);
});

test('cache status is kept per store and per user, unknowns are not stored', () => {
  const db = openDb(':memory:');
  db.cache.set('torbox', 'userA', new Map([[hash('a'), true], [hash('b'), false], [hash('c'), null]]), 1000);
  const a = db.cache.get('torbox', 'userA', [hash('a'), hash('b'), hash('c')], { now: 2000 });
  assert.deepEqual(a.get(hash('a')), { cached: true, checkedAt: 1000 });
  assert.equal(a.get(hash('b')).cached, false);
  assert.equal(a.has(hash('c')), false);
  assert.equal(db.cache.get('torbox', 'userB', [hash('a')]).size, 0, 'another user never sees it');
  assert.equal(db.cache.get('torbox', 'userA', [hash('a')], { maxAgeMs: 500, now: 2000 }).size, 0, 'stale entries are ignored');
});

test('scrape log counts hits and lists stale popular ids', () => {
  const db = openDb(':memory:');
  db.scrapes.record('tt1', 5, 1000);
  db.scrapes.record('tt1', 7, 2000);
  db.scrapes.record('tt2', 1, 1500);
  db.scrapes.record('tt3', 1, 9000);
  assert.deepEqual(db.scrapes.get('tt1'), { scrapedAt: 2000, found: 7, hits: 2 });
  assert.deepEqual(db.scrapes.stalePopular({ staleMs: 5000, now: 10000 }).map((r) => r.stremId), ['tt1', 'tt2']);
});

test('v2 database upgrades in place and shared pack labels remain episode-specific after restart', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simpletv-upgrade-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const file = path.join(dir,'test.db');
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const old = new DatabaseSync(file);
  old.exec('CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (2);');
  for (const sql of MIGRATIONS.slice(0,2)) old.exec(sql);
  old.exec("INSERT INTO configs VALUES ('test','opaque',NULL,0,0,NULL,1);");
  old.exec("INSERT INTO torrents VALUES ('h','From S01',0,0,'Test',0,0); INSERT INTO stremid_hashes VALUES ('tt1:1:1','h',0);");
  old.close();
  const db = openDb(file);
  assert.equal(db.torrents.listForStremId('tt1:1:1')[0].title, 'From S01');
  for (const ep of ['01','10']) {
    db.torrents.saveForStremId('tt1:1:' + Number(ep), [{ infoHash:'h', title:'From S01E' + ep, source:'Test' }]);
  }
  db.close();
  const after = openDb(file);
  assert.equal(after.raw.prepare('SELECT revoked FROM configs').get().revoked, 1);
  assert.equal(after.torrents.listForStremId('tt1:1:1')[0].title, 'From S01E01');
  assert.equal(after.torrents.listForStremId('tt1:1:10')[0].title, 'From S01E10');
  after.close();
});

test('warm audio labels stay scoped to the episode and clear on refresh', () => {
  const db = openDb(':memory:');
  const row = {infoHash:hash('c'),title:'Show S01'};
  db.torrents.saveForStremId('tt1:1:1',[{...row,audioLabels:['Hindi','German']}]);
  db.torrents.saveForStremId('tt1:1:2',[row]);
  assert.deepEqual(db.torrents.listForStremId('tt1:1:1')[0].audioLabels,['Hindi','German']);
  assert.equal(db.torrents.listForStremId('tt1:1:2')[0].audioLabels,undefined);
  db.torrents.saveForStremId('tt1:1:1',[row]);
  assert.equal(db.torrents.listForStremId('tt1:1:1')[0].audioLabels,undefined);
  db.close();
});

test('warm releaseTitle (pack_title) persists per episode and clears on refresh', () => {
  const db = openDb(':memory:');
  const base = { infoHash: hash('d'), title: "S01E01-I'm Used to It.mkv", source: 'Torrentio' };
  db.torrents.saveForStremId('tt21209876:1:1', [{ ...base, releaseTitle: 'Solo Leveling S01 Complete 1080p GERMAN' }]);
  db.torrents.saveForStremId('tt21209876:1:2', [{ ...base, title: 'S01E02.mkv' }]);
  assert.equal(db.torrents.listForStremId('tt21209876:1:1')[0].releaseTitle, 'Solo Leveling S01 Complete 1080p GERMAN');
  assert.equal(db.torrents.listForStremId('tt21209876:1:2')[0].releaseTitle, undefined);
  db.torrents.saveForStremId('tt21209876:1:1', [base]);
  assert.equal(db.torrents.listForStremId('tt21209876:1:1')[0].releaseTitle, undefined);
  db.close();
});

test('users.deleteById revokes and wipes configs owned by the deleted user', () => {
  const db = openDb(':memory:');
  db.users.create('u_gdpr123456', 'gdpr@example.com', 'hash');
  db.configs.insert('c_owned', 'v1.secret.blob', null, 1000, 'u_gdpr123456');
  db.configs.insert('c_other', 'v1.other.blob', null, 1000, 'u_other999999');
  assert.equal(db.users.deleteById('u_gdpr123456'), true);
  const owned = db.configs.get('c_owned');
  assert.equal(owned.revoked, true);
  assert.equal(owned.blob, '');
  assert.equal(db.raw.prepare('SELECT user_id FROM configs WHERE id = ?').get('c_owned').user_id, null);
  assert.equal(db.configs.get('c_other').revoked, false);
  db.close();
});

