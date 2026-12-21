import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readTracks } from './tracks.js';
import { inspectTracks, knownTracks, allowedCDN } from './track-probe.js';
import { enrich } from './pipeline/enrich.js';
import { formatStream } from './pipeline/format.js';
import { normalizeConfig } from './config.js';

const hex = s => Buffer.from(s,'hex');
function elem(id, ...parts) {
  const b=Buffer.concat(parts);
  assert.ok(b.length<127);
  return Buffer.concat([hex(id), Buffer.from([128+b.length]), b]);
}
const track=(type,lang)=>elem('ae',elem('83',Buffer.from([type])),elem('22b59c',Buffer.from(lang)));
const sample=Buffer.concat([elem('1a45dfa3'),hex('18538067ff'),
  elem('1654ae6b',track(1,'ita'),track(2,'eng'),track(2,'und'),track(17,'ger'))]);
const expected={audio:['english'],subtitles:['german'],count:2,unknown:1};

test('MKV separates subtitle, video and untagged audio and rejects truncated tables',()=>{
  assert.deepEqual(readTracks(sample),expected);
  for(let n=0;n<sample.length;n++) assert.equal(readTracks(sample.subarray(0,n)),null);
  assert.equal(readTracks(Buffer.alloc(100)),null);
});
test('MP4 ignores metadata outside the movie tracks and parses version 1 mdhd',()=>{
  function box(type,...parts) {
    const b=Buffer.concat([Buffer.alloc(4),Buffer.from(type),...parts]);
    b.writeUInt32BE(b.length);
    return b;
  }
  const header=Buffer.alloc(36);
  header[0]=1;
  header.writeUInt16BE((5<<10)+(14<<5)+7,32);
  const a=box('trak',box('mdia',box('mdhd',header),box('hdlr',Buffer.alloc(8),Buffer.from('soun'))));
  const b=Buffer.concat([box('ftyp'),box('free',a),box('moov',a)]);
  assert.deepEqual(readTracks(b),{audio:['english'],subtitles:[],count:1,unknown:0});
  assert.equal(readTracks(b.subarray(0,-1)),null);
});
test('track probing is opt-in and limited to TorBox CDN hosts and individual account files',async()=>{
  for (const raw of [undefined,false,'true','false',1]) assert.equal(normalizeConfig({verifyTracks:raw}).verifyTracks,false);
  assert.equal(normalizeConfig({verifyTracks:true}).verifyTracks,true);
  for(const s of ['http://a.tb-cdn.io','https://a.tb-cdn.st.evil.test','https://a.tb-cdn.st:8443','https://user@a.tb-cdn.io','https://127.0.0.1']) assert.equal(allowedCDN(new URL(s)),false);
  let reads=0;
  const ask=()=>inspectTracks('a','hash',0,'https://cdn.ceur.tb-cdn.st/media',async()=>{reads++;return sample;});
  await Promise.all([ask(),ask()]);
  assert.equal(reads,1);
  assert.deepEqual(knownTracks('a','hash',0),expected);
  assert.equal(knownTracks('b','hash',0),undefined);
  assert.equal(knownTracks('a','hash',1),undefined);
});
test('file tags override misleading release languages in ranking and on screen',()=>{
  const title='Example.2020.German.Hindi.1080p.mkv';
  const [row]=enrich([{title,infoHash:'a'}],{filesMap:new Map([['a',[{name:title,tracks:expected,id:0}]]])});
  assert.deepEqual(row.languages,['english']);
  const stream=formatStream(row,{providerShort:'TB'});
  assert.match(stream.title,/Audio tags: english, 1 unknown · Subtitles: german/);
  assert.doesNotMatch(stream.title,/🇩🇪|🇮🇳/);
});

test('single episode audio labels use the selected filename, never another folder or a guessed MULTI language', () => {
  const languages = (name, tracks) => enrich([{title:'Show.S01E01.MULTI',infoHash:'a'}], {
    season:1, episode:1, filesMap:new Map([['a',[{path:'German/'+name,id:0,tracks}]]]),
  })[0].languages.slice().sort();
  assert.deepEqual(languages('Show.S01E01.Hindi.English.mkv'), ['english','hindi']);
  assert.deepEqual(languages('Show.S01E01.Deutsch.mkv'), ['german']);
  assert.deepEqual(languages('Show.S01E01.MULTI.mkv'), []);
  assert.deepEqual(languages('Show.S01E01.Hindi.mkv',{audio:['english']}), ['english']);
});
