import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getStreams } from './addon.js';
import { normalizeConfig } from './config.js';
import { _setLookup } from './ssrf.js';
import { mockFetch, quiet } from './test/fetch-mock.js';

const host = 'https://aiostreams.elfhosted.com';
const url = host + '/stremio/playback/fixture';
const title = 'Tulsa King S01E01 2160p AMZN WEB-DL HEVC [Hindi DDP 2.0 + English DDP 5.1].mkv';
const stream = (filename, extra = {}) => ({name:'HdHub (Instant TB) (2160p)', url,
  behaviorHints:{filename, videoSize:5000000},...extra});

test('direct AIO matches are opt-in, private and episode-specific, never probed or treated as a local cache hit', async t => {
  quiet(t);
  _setLookup(async () => [{address:'93.184.216.34'}]);
  t.after(() => _setLookup());
  const mock = mockFetch([
    [/cinemeta/, () => ({meta:{name:'Tulsa King',videos:[{season:1,episode:1}]}})],
    [/\/stremio\/fixture\/stream\//, () => ({streams:[
      stream(title), stream('Tulsa.King.S01E01.1080p.Deutsch.mkv',{url:url+'2'}),
      stream(title.replace('E01','E02')), stream(title.replace('E01','')),
      stream(title.replace('Tulsa King','Other Show')),
      stream(title,{url:'https://example.org/playback/secret'}),
      stream(title,{url:host+'/not-playback/other'}),
      stream(title,{name:'Not cached (Instant TB)'}),
      stream(title,{name:'HdHub (Download TB)'}),
    ]})],
  ]);
  t.after(() => mock.restore());
  const cfg = normalizeConfig({provider:'torbox',providerKey:'fake',disableUncached:true,
    addons:[host+'/stremio/fixture/manifest.json'],langFirst:true,preferredLang:['german','hindi']});
  const req = {type:'series',id:'tt16358384:1:1',cfg,configToken:'c_'+'a'.repeat(22),useDb:false};
  assert.deepEqual(await getStreams(req),[]);
  cfg.includeAioInstant = true;
  assert.deepEqual(await getStreams({...req,configToken:'legacy'}),[]);
  const rows = await getStreams(req);
  assert.deepEqual(rows.map(s=>s.url),[url+'2',url]);
  assert.match(rows[0].title,/🇩🇪/);
  assert.match(rows[1].title,/🇮🇳/);
  assert.ok(rows.every(s => !s.behaviorHints.cached && !s.behaviorHints.bingeGroup));
  assert.deepEqual(await getStreams({...req,id:'tt16358384:1:11'}),[]);
  assert.deepEqual(await getStreams({...req,cfg:{...cfg,addons:['https://example.org/stremio/fixture']}}),[]);
  assert.equal(mock.urls(/\/playback\/|checkcached|createtorrent/).length,0);
});

test('AIO audio claims are separated from subtitles and extensionless video release labels stay eligible', async () => {
  const {aioStreams} = await import('./sources/addons.js');
  const {enrich} = await import('./pipeline/enrich.js');
  const data = {streams:[
    stream("The Devil's Hour S01E01_3_33.mp4",{description:'Languages: German, Hindi, English | Subtitles: Czech, French'}),
    stream("The Devil's Hour S01E01 1080p BluRay REMUX AVC x264 (Example-Group)",{description:'Languages: English | Subtitles: German, Hindi'}),
    stream("The Devil's Hour S01E01 1080p x264.exe"),
  ]};
  const rows = enrich(aioStreams(data,host+'/stremio/fixture',{user:{includeAioInstant:true,provider:'torbox'},
    meta:{name:"The Devil's Hour"},type:'series',season:1,episode:1}));
  assert.deepEqual(rows.map(r=>r.resolution),['4k','1080p']);
  assert.deepEqual(rows[0].languages.sort(),['english','german','hindi']);
  assert.deepEqual(rows[1].languages,['english']);
});

test('direct multilingual results survive a same-name same-size local cached file', async () => {
  const {dedupe}=await import('./pipeline/dedupe.js');
  const title='The Devils Hour S01E03.mkv';
  const base={title,displayTitle:title,size:1000000000};
  const local={...base,infoHash:'a'.repeat(40),cached:true,languages:[]};
  const direct={...base,directUrl:url,cached:null,languages:['german','hindi']};
  assert.deepEqual(dedupe([local,direct,{...direct}]),[local,direct]);
});
