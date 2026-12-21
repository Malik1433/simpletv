import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { openDb, getDb } from './db.js';
import { mockFetch, hash } from './test/fetch-mock.js';
import { getMeta } from './sources/meta.js';
import { getStreams } from './addon.js';
import { normalizeConfig } from './config.js';
import { invalidFile, noteInvalidFile } from './unplayable.js';
import { accountTag } from './account-tag.js';
import search from './sources/torbox-search.js';
process.env.DB_PATH = ':memory:';

test('title index survives restart and stores only matching metadata', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-index-'));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  const file = path.join(dir,'test.db');
  const mock = mockFetch([[/cinemeta/, () => ({ meta: { name:'Example', id:'tt81111', poster:'omit',
    videos:[{id:'tt81111:1:1', season:1, episode:1, thumbnail:'omit'}] } })]]);
  t.after(() => mock.restore());
  let db = openDb(file);
  await getMeta('series','tt81111',db);
  assert.equal(await getMeta('movie','tt81112',db),null);
  db.close();
  db = openDb(file);
  t.after(() => db.close());
  const saved = db.titles.get('series:tt81111');
  assert.doesNotMatch(JSON.stringify(saved), /omit/);
  assert.equal((await getMeta('series','tt81111',db)).videos[0].episode,1);
  assert.equal(db.titles.get('movie:tt81112'),undefined);
});

test('outage permits recent movie fallback but never stale episode or expired movie data', async t => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  const mock = mockFetch([[/cinemeta/, () => { throw Error('offline'); }]]);
  t.after(() => mock.restore());
  for (const [type,id,hours,valid] of [['series','tt81210',1,false],['movie','tt81211',10,true],['movie','tt81212',25,false]]) {
    db.titles.put(type+':'+id,{name:'Example'},Date.now()-hours*3600000);
    assert.equal(Boolean(await getMeta(type,id,db)),valid);
  }
});

test('wrong file expires and cannot hide another account or episode', () => {
  noteInvalidFile('a','tt1:1:3','h',100);
  assert.ok(invalidFile('a','tt1:1:3','h',101));
  assert.ok(!invalidFile('b','tt1:1:3','h',101));
  assert.ok(!invalidFile('a','tt1:1:4','h',101));
  assert.ok(!invalidFile('a','tt1:1:3','h',600101));
});

test('verified warm file can precede slow library but missing file waits for recovery', async t => {
  const db=getDb();
  const id='tt81222';
  const cfg=normalizeConfig({provider:'torbox',providerKey:'index-test',disableUncached:true});
  const title='Example.2024.1080p.mkv';
  db.titles.put('movie:'+id,{name:'Example', year:2024});
  db.torrents.saveForStremId(id,[{infoHash:hash('a'),title}]);
  db.scrapes.record(id,1);
  let hold=false, release;
  const gate = new Promise(resolve => {release=resolve;});
  const timer = setTimeout(release,2000);
  t.after(()=>{clearTimeout(timer);release();});
  const mock=mockFetch([
    [/search-api/,()=>{throw new Error('offline',{cause:{code:'ENOTFOUND'}});}],
    [/downloads\/search/,async()=>{if(hold)await gate;return {success:true,data:[{name:title,hash:hash('b'),download_type:'torrent'}]};}],
    [/checkcached/,url=>({data:['a','b'].filter(c=>url.includes(hash(c))).map(c=>({hash:hash(c),files:[{id:1,name:title,size:123}]}))})],
  ]);
  t.after(()=>mock.restore());
  await search.tasks({type:'movie',name:'Example',imdbId:id,user:{provider:'torbox',key:'init'}})[0].run();
  hold=true;
  let partial=false;
  const request={type:'movie',id,cfg,baseUrl:'https://test.invalid',onPartial:()=>{partial=true;}};
  const first=await getStreams(request);
  assert.equal(partial,true);
  assert.equal(first.length,1);
  noteInvalidFile(accountTag(cfg.provider,cfg.providerKey),id,hash('a'));
  setTimeout(release,150);
  const next=await getStreams(request);
  assert.equal(next.length,1);
  assert.ok(next[0].url.includes(hash('b')));
  assert.equal(db.torrents.listForStremId(id).length,1);
});
