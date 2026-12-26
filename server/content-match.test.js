import { test } from 'node:test';
import assert from 'node:assert/strict';
import { episodeAvailable, fileMatchesContent, matchesTitle, validContentId } from './content-match.js';
import { buildContext, findTorrents, mergeResults } from './sources/index.js';
import { pickFile, matchesEpisode } from './parse.js';
import { openDb } from './db.js';
import { mockFetch, quiet, hash } from './test/fetch-mock.js';
import { getProvider } from './debrid.js';

const show = { name:'From', year:'2022', videos: Array.from({length:10},(_,i)=>({id:'tt9813792:1:'+(i+1),season:1,episode:i+1})) };
const film = { name:'Example Film',year:'2024' };
const torrent = (h,title,source='TorBox')=>({infoHash:hash(h),title,source,seeders:100,size:100});

test('rejects unrelated films, misleading title prefixes, sequels and remakes even if IMDb-keyed',()=>{
  const ctx=buildContext('movie','tt9999990',film);
  const out=mergeResults([
    torrent('a','Example Film 2024 1080p'),
    torrent('b','Example Film 2 2024 1080p'),
    torrent('c','Unrelated Example Film 2024 1080p','Torrentio'),
    torrent('d','Example Filmmaker 2024 1080p','Zilean'),
    torrent('e','Example Film 1999 1080p','YTS'),
    torrent('f','Example Film S01E01 1080p'),
  ],ctx);
  assert.deepEqual(out.map(t=>t.infoHash),[hash('a')]);
  assert.ok(matchesTitle('Der Beispiel Film 2024 1080p',{...film,aliases:['Der Beispiel Film']},'movie'));
});

test('rejects unrelated cartoons and wrong episodes from all source types',()=>{
  const ctx=buildContext('series','tt9813792:1:10',show);
  const out=mergeResults([
    torrent('a','From S01E10 1080p'),
    torrent('b','From S01E11 1080p'),
    torrent('c','From the Cartoon S01E10 1080p','Torrentio'),
    torrent('d','Different Cartoon S01E10 1080p','Zilean'),
    torrent('e','From S02E10 1080p'),
    torrent('f','From S01 Complete 1080p'),
  ],ctx);
  assert.deepEqual(out.map(t=>t.infoHash),[hash('a'),hash('f')]);
});

test('a season with ten known episodes cannot return streams for 11, 12 or 13 even from old DB cache',async t=>{
  quiet(t);
  const mock=mockFetch([[/cinemeta/,()=>({meta:show})]]);
  t.after(()=>mock.restore());
  const db=openDb(':memory:');t.after(()=>db.close());
  for(const ep of [11,12,13]){
    const id='tt9813792:1:'+ep;
    db.torrents.saveForStremId(id,[torrent('a','From S01E'+ep+' 1080p')]);
    db.scrapes.record(id,1);
    const result=await findTorrents('series',id,{db,sources:[{id:'unexpected',tasks(){assert.fail('search must not start')}}]});
    assert.deepEqual(result.torrents,[]);
  }
  assert.ok(episodeAvailable(show,'tt9813792:1:10'));
  assert.equal(episodeAvailable({...show,videos:[{season:1,episode:10,released:'2099-01-01'}]},'tt9813792:1:10'),false);
  assert.ok(episodeAvailable({name:'From'},'tt9813792:1:11'),'missing list is not proof');
});

test('strict file choice refuses unrelated files, missing episodes and wrong-season directories',()=>{
  const matchContent=f=>fileMatchesContent(f,show,'series');
  const opts={season:1,episode:10,strict:true,matchContent};
  assert.equal(pickFile([{name:'Cartoon.S01E10.mkv',size:900}],opts),null);
  assert.equal(pickFile([{name:'From.mkv',size:900}],opts),null);
  assert.equal(pickFile([{name:'From.S01E09.mkv'}],opts),null);
  assert.equal(pickFile([{name:'E10.mkv',path:'From/Season 2/E10.mkv'}],opts),null);
  assert.equal(pickFile([{name:'E10.mkv',path:'From/Season 1/E10.mkv'}],opts).name,'E10.mkv');
  assert.equal(matchesEpisode('From S01E01E03',1,2),false);
  assert.equal(matchesEpisode('From S01 EP (01-10)',1,11),false);
  assert.ok(matchesEpisode('From S01 EP (01-10)',1,10));
  assert.equal(validContentId('movie','tt1:1:1'),false);
  assert.equal(validContentId('series','tt1:1:0'),false);
});

test('TorBox refuses mismatched actual file instead of requesting its CDN link',async t=>{
  quiet(t);
  const h=hash('a');
  const mock=mockFetch([
    [/mylist/,()=>({data:[{id:1,hash:h,download_finished:true,files:[{id:11,name:'Cartoon.S01E10.mkv',size:1}]}]})],
    [/requestdl/,()=>({data:'https://example.test/invalid'})]
  ]);
  t.after(()=>mock.restore());
  await assert.rejects(getProvider('torbox','test-mismatch-xyz').resolve(h,{season:1,episode:10,matchContent:f=>fileMatchesContent(f,show,'series')}),{code:'NO_VIDEO'});
  assert.equal(mock.urls(/requestdl/).length,0);
});

test('bit depth and channel counts after the episode do not extend its range', () => {
  for (const suffix of ['.10.bit', ' - 10 bit', '.5.1', '.7.1', ' - 5.1', ' - 7.1', ' 24 FPS', ' - 10 GB']) {
    const name = 'From.S01E01' + suffix + '.mkv';
    assert.ok(matchesEpisode(name, 1, 1));
    for (const episode of [2, 5, 7, 10]) {
      assert.equal(matchesEpisode(name, 1, episode), false, name);
      assert.equal(pickFile([{ name }], { season: 1, episode, strict: true }), null);
    }
  }
  assert.ok(matchesEpisode('From.S01E01-E03', 1, 2));
  assert.ok(matchesEpisode('From.S01E01-03', 1, 3));
  assert.ok(matchesEpisode('From.S01E01E03', 1, 3));
});

test('original movie aliases, punctuation and genre-year labels still reject incorrect remakes',async t=>{
  const { getMeta } = await import('./sources/meta.js');
  const mock=mockFetch([
    [/tt0018770/,()=>({meta:{name:'The Fall of the House of Usher',year:'1928',imdb_id:'tt0018770'}})],
    [/tt0018737/,()=>({meta:{name:"Pandora’s Box",year:'1929',imdb_id:'tt0018737'}})],
  ]);
  t.after(()=>mock.restore());
  const usher=await getMeta('movie','tt0018770');
  assert.ok(matchesTitle('La.Chute.de.la.Maison.Usher.1928.1080p.mkv',usher,'movie'));
  assert.ok(buildContext('movie','tt0018770',usher).movieQueries.includes('La Chute de la maison Usher 1928'));
  assert.ok(!matchesTitle('The Fall of the House of Usher 1960.mkv',usher,'movie'));
  const box=await getMeta('movie','tt0018737');
  assert.ok(matchesTitle('Pandoras.Box.1929.1080p.mkv',box,'movie'));
  assert.ok(matchesTitle('Die.Buchse.der.Pandora.1929.mkv',box,'movie'));
  const racket={name:'The Racket',year:'1928'};
  assert.ok(fileMatchesContent({name:'The Racket (Crime Drama 1928) Cast.mp4'},racket,'movie'));
  for(const name of ['The Racket (Crime Drama 1951).mp4','The Racket Returns (1928).mp4','The Racket (Crime Drama 1928) S01E01.mp4']){
    assert.ok(!matchesTitle(name,racket,'movie'));
  }
});

test('accepts compact multi-episode packs and German Staffel/Folge season markers', () => {
  assert.equal(matchesTitle('Tantara.S01E01E08.720p.Rus.ColdFilm', { name: 'Tantara' }, 'series'), true);
  assert.equal(matchesTitle('Dark.Staffel.1.German.1080p.WEB-DL', { name: 'Dark' }, 'series'), true);
  assert.equal(matchesTitle('Dark.Folge.01.German.1080p.WEB-DL', { name: 'Dark' }, 'series'), true);
});

test('episodeAvailable allows same-day timezone/early drops within 24h while blocking later future episodes', () => {
  const now = Date.parse('2026-12-26T00:15:00Z');
  const soon = { name: 'Harry Potter', videos: [{ season: 1, episode: 1, released: '2026-12-26T04:00:00Z' }] };
  const later = { name: 'Harry Potter', videos: [{ season: 1, episode: 3, released: '2026-12-29T04:00:00Z' }] };
  assert.equal(episodeAvailable(soon, 'tt13918446:1:1', now), true);
  assert.equal(episodeAvailable(later, 'tt13918446:1:3', now), false);
});

test('accepts region-tagged series, anime bare episodes, season subtitles, and Folge/1x01 pack files while keeping false matches rejected', () => {
  assert.equal(matchesTitle('The.Office.US.S01E01.1080p.BluRay.x265-RARBG.mp4', { name: 'The Office' }, 'series'), true);
  assert.equal(matchesTitle('Shameless (US) (2011) - S01E01 - Pilot.mkv', { name: 'Shameless' }, 'series'), true);
  assert.equal(matchesTitle('[kutil] Solo Leveling - 01 (2160p H265).mkv', { name: 'Solo Leveling' }, 'series'), true);
  assert.equal(matchesTitle('Harry.Potter.and.the.Philosophers.Stone.S01E01.1080p.WEB-DL.mkv', { name: 'Harry Potter' }, 'series'), true);
  assert.equal(fileMatchesContent({ name: 'Folge 01.mkv', path: 'Dark/Staffel 1/Folge 01.mkv' }, { name: 'Dark' }, 'series'), true);
  assert.equal(fileMatchesContent({ name: '1x01.mkv', path: 'Dark/Season 1/1x01.mkv' }, { name: 'Dark' }, 'series'), true);

  assert.equal(matchesTitle('From the Cartoon S01E10 1080p', { name: 'From' }, 'series'), false);
  assert.equal(matchesTitle('Harry Potter Wizards of Baking S01E01 1080p', { name: 'Harry Potter' }, 'series'), false);
  assert.equal(matchesTitle('Example Film 2 2024 1080p', { name: 'Example Film', year: '2024' }, 'movie'), false);
  assert.equal(matchesTitle('From US Navy 1080p', { name: 'From' }, 'series'), false);
});

test('matches ampersand/and variants and spaced bilingual slash titles while enforcing movie years', () => {
  assert.equal(matchesTitle('Deadpool and Wolverine (2024) 4320p HDR.mkv', { name: 'Deadpool & Wolverine', year: '2024' }, 'movie'), true);
  assert.equal(matchesTitle('Deadpool.Wolverine.2024.2160p.WEB-DL.mkv', { name: 'Deadpool and Wolverine', year: '2024' }, 'movie'), true);
  assert.equal(matchesTitle('Гарри Поттер / Harry Potter / Сезон: 1 [2026 WEB-DL 2160p]', { name: 'Harry Potter' }, 'series'), true);
  assert.equal(matchesTitle('На Западном фронте / Im Westen nichts Neues [2022 UHD BDRemux]', { name: 'All Quiet on the Western Front', aliases: ['Im Westen nichts Neues'], year: '2022' }, 'movie'), true);
  assert.equal(matchesTitle('Remake / Example Film [1999]', { name: 'Example Film', year: '2024' }, 'movie'), false);
});


