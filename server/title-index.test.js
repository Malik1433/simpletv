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
  const prevMode = process.env.TORBOX_SEARCH_MODE;
  process.env.TORBOX_SEARCH_MODE = 'global';
  const { resetTorboxSearchState } = await import('./sources/torbox-search.js');
  resetTorboxSearchState();
  t.after(() => {
    resetTorboxSearchState();
    if (prevMode === undefined) delete process.env.TORBOX_SEARCH_MODE; else process.env.TORBOX_SEARCH_MODE = prevMode;
  });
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

test('movie metadata fallback requires matching IMDb, type and year, and never handles series', async t => {
  let backup={imdb_id:'tt833301',type:'movie',name:'Example',releaseInfo:'1928'};
  const mock=mockFetch([
    [/v3-cinemeta/,()=>{throw Error('offline');}],
    [/cinemeta-live/,()=>({meta:backup})],
  ]);
  t.after(()=>mock.restore());
  const m=await getMeta('movie','tt833301');
  assert.equal(m.year,'1928');
  assert.equal(await getMeta('movie','tt833302'),null);
  backup={...backup,imdb_id:'tt833303',type:'series'};
  assert.equal(await getMeta('movie','tt833303'),null);
  backup={...backup,imdb_id:'tt833304',type:'movie',releaseInfo:undefined};
  assert.equal(await getMeta('movie','tt833304'),null);
  assert.equal(await getMeta('series','tt833305'),null);
  assert.equal(mock.urls(/cinemeta-live/).length,4);
});

test('slow movie lookup accepts a verified alternate response without waiting for the primary',async t=>{
  let finish;
  const gate=new Promise(resolve=>{finish=resolve;});
  const timer=setTimeout(finish,2000);
  t.after(()=>{clearTimeout(timer);finish();});
  const mock=mockFetch([
    [/v3-cinemeta/,async()=>{await gate;return {meta:{name:'Primary'}};}],
    [/cinemeta-live/,()=>({meta:{name:'Alternate',imdb_id:'tt833306',type:'movie',year:1928}})],
  ]);
  t.after(()=>mock.restore());
  assert.equal((await getMeta('movie','tt833306')).name,'Alternate');
});

test('IMDb canonical title promotes renamed show name and preserves stale Cinemeta title as alias', async t => {
  const { matchesTitle, fileMatchesContent } = await import('./content-match.js');
  const db = openDb(':memory:');
  t.after(() => db.close());
  const mock = mockFetch([
    [/v3-cinemeta\.strem\.io\/meta\/series\/tt35685457\.json/, () => ({ meta: { id: 'tt35685457', type: 'series', name: 'Show Business', releaseInfo: '2026–' } })],
    [/v3\.sg\.media-imdb\.com\/suggestion\/t\/tt35685457\.json/, () => ({ d: [{ id: 'tt35685457', l: 'Tantara', y: 2026 }] })],
  ]);
  t.after(() => mock.restore());

  const meta = await getMeta('series', 'tt35685457', db);
  assert.equal(meta.name, 'Tantara');
  assert.ok(meta.aliases.includes('Show Business'));
  assert.ok(matchesTitle('Tantara.S01E01.1080p.NF.WEB-DL.mkv', meta, 'series'));
  assert.ok(fileMatchesContent({ name: 'Show.Business.S01E01.1080p.mkv' }, meta, 'series'));
  const saved = db.titles.get('series:tt35685457');
  assert.equal(saved.meta.name, 'Tantara');
  assert.ok(saved.meta.aliases.includes('Show Business'));
});

test('getMeta preserves runtime in SQLite cache and merges Latin TVMaze aliases resiliently', async t => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  const mock = mockFetch([
    [/v3-cinemeta\.strem\.io\/meta\/series\/tt6468322\.json/, () => ({ meta: { id: 'tt6468322', type: 'series', name: 'Money Heist', runtime: '70 min', country: 'Spain' } })],
    [/api\.tvmaze\.com\/lookup\/shows\?imdb=tt6468322/, () => ({ id: 27436, name: 'La Casa de Papel' })],
    [/api\.tvmaze\.com\/shows\/27436\/akas/, () => ([{ name: 'Haus des Geldes' }, { name: 'Бумажный дом' }, { name: '-bad' }, { name: 'A' }])],
  ]);
  t.after(() => mock.restore());

  const meta = await getMeta('series', 'tt6468322', db);
  assert.equal(meta.runtime, '70 min');
  assert.ok(meta.aliases.includes('La Casa de Papel'));
  assert.ok(meta.aliases.includes('Haus des Geldes'));
  assert.ok(!meta.aliases.includes('Бумажный дом'));
  assert.ok(!meta.aliases.includes('-bad'));
  assert.equal(db.titles.get('series:tt6468322').meta.runtime, '70 min');

  const failMock = mockFetch([
    [/v3-cinemeta\.strem\.io\/meta\/movie\/tt15398776\.json/, () => ({ meta: { id: 'tt15398776', type: 'movie', name: 'Oppenheimer', runtime: '180 min', year: '2023' } })],
    [/api\.tvmaze\.com/, () => { throw new Error('tvmaze down'); }],
  ]);
  t.after(() => failMock.restore());
  const opp = await getMeta('movie', 'tt15398776', db);
  assert.equal(opp.runtime, '180 min');
  assert.equal(db.titles.get('movie:tt15398776').meta.runtime, '180 min');
});

test('getMeta merges Wikidata German/original movie aliases and survives Wikidata errors', async t => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  const mock = mockFetch([
    [/v3-cinemeta\.strem\.io\/meta\/movie\/tt1016150\.json/, () => ({ meta: { id: 'tt1016150', type: 'movie', name: 'All Quiet on the Western Front', year: '2022', runtime: '148 min' } })],
    [/query\.wikidata\.org\/sparql/, () => ({
      results: { bindings: [{ orig: { value: 'Im Westen nichts Neues' }, label: { value: 'Im Westen nichts Neues' } }, { orig: { value: '기생충' } }] },
    })],
  ]);
  t.after(() => mock.restore());

  const meta = await getMeta('movie', 'tt1016150', db);
  assert.ok(meta.aliases.includes('Im Westen nichts Neues'));
  assert.ok(!meta.aliases.includes('기생충'));
  assert.equal(db.titles.get('movie:tt1016150').meta.runtime, '148 min');

  const errMock = mockFetch([
    [/v3-cinemeta\.strem\.io\/meta\/movie\/tt9911223\.json/, () => ({ meta: { id: 'tt9911223', type: 'movie', name: 'Fallback Movie', year: '2024' } })],
    [/query\.wikidata\.org\/sparql/, () => { throw new Error('wikidata down'); }],
  ]);
  t.after(() => errMock.restore());
  const fb = await getMeta('movie', 'tt9911223', db);
  assert.equal(fb.name, 'Fallback Movie');
});


