import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hash, mockFetch, quiet, reply } from './test/fetch-mock.js';
import search from './sources/torbox-search.js';
import { settle } from './sources/util.js';
import { resetMetrics, snapshot } from './metrics.js';
import { parseLanguages } from './parse.js';
import { parseSubtitleLanguages } from './lang.js';
import { matchesTitle } from './content-match.js';
import { normalizeConfig } from './config.js';
import { sortStreams } from './pipeline/sort.js';
import { enrich } from './pipeline/enrich.js';
import { presetById } from '../web/src/presets.js';
import { SORT_KEYS } from '../web/src/options.js';

const task = (key, episode = 1) => search.tasks({
  user: { provider: 'torbox', key }, type: 'series', imdbId: 'tt9000010', season: 1, episode,
})[0].run;
const ok = { success: true, data: { torrents: [] } };
const run = key => settle('torbox-search', task(key));

const enableGlobal = (t) => {
  const prev = process.env.TORBOX_SEARCH_MODE;
  process.env.TORBOX_SEARCH_MODE = 'global';
  t.after(() => { if (prev === undefined) delete process.env.TORBOX_SEARCH_MODE; else process.env.TORBOX_SEARCH_MODE = prev; });
};

test('TorBox search shares identical concurrent calls only and retains no completed results', async t => {
  enableGlobal(t);
  const mock = mockFetch([[/search-api/, () => ok]]);
  t.after(() => mock.restore());
  await Promise.all([task('A')(), task('A')(), task('B')(), task('A', 2)()]);
  assert.equal(mock.calls.length, 3);
  await task('A')();
  assert.equal(mock.calls.length, 4);
});

test('TorBox throttling is scoped to one account and expires without a restart', async t => {
  quiet(t);
  enableGlobal(t);
  resetMetrics();
  let now = 100000;
  t.mock.method(Date, 'now', () => now);
  const mock = mockFetch([[/search-api/, () => mock.calls.length === 1 ? reply(429, { detail: 'private' }) : ok]]);
  t.after(() => mock.restore());
  await run('limited');
  await run('limited');
  await run('other');
  assert.equal(mock.calls.length, 2);
  assert.equal(snapshot().counters['source.torbox-search.fail'], 1);
  assert.equal(snapshot().counters['torbox_search.error.http_429'], 1);
  assert.equal(snapshot().counters['torbox_search.skipped'], 1);
  now += 61000;
  await run('limited');
  assert.equal(mock.calls.length, 3);
  assert.equal(snapshot().counters['source.torbox-search.ok'], 2);
});

test('TorBox timeout and 503 trigger backoff and diagnostics contain no request data', async t => {
  quiet(t);
  enableGlobal(t);
  resetMetrics();
  const mock = mockFetch([[/search-api/, () => {
    if (mock.calls.length === 1) throw new DOMException('secret', 'AbortError');
    return reply(503, { detail: 'secret' });
  }]]);
  t.after(() => mock.restore());
  await run('secret');
  await run('secret');
  await run('secret');
  assert.equal(mock.calls.length, 2);
  const c = snapshot().counters;
  assert.equal(c['torbox_search.error.timeout'], 1);
  assert.equal(c['torbox_search.error.http_503'], 1);
  assert.doesNotMatch(JSON.stringify(snapshot()), /secret|tt9000010/);
});

test('TorBox rejects malformed and error responses without exposing provider text', async t => {
  enableGlobal(t);
  const mock = mockFetch([[/search-api/, () => mock.calls.length === 1 ? { success: false, detail: 'secret' } : {raw:'secret'}]]);
  t.after(() => mock.restore());
  await assert.rejects(task('bad')(), { message: 'TorBox Search provider_error' });
  await assert.rejects(task('bad')(), { message: 'TorBox Search invalid_response' });
});

test('Audio is distinct from subtitles in common multilingual labels', () => {
  for (const [label, audio, sub] of [
    ['Deutsch.DL.VOSTFR', 'german', 'french'], ['English.GerSub', 'english', 'german'],
    ['English Subs: Hindi', 'english', 'hindi'], ['Hindi.Tamil.Subs', 'hindi', 'tamil'],
    ['English.Deutsch.Untertitel', 'english', 'german'], ['Urdu.Subtitles.Telugu.Subs', null, 'telugu'],
    ['Japanese.Subs: Korean', 'japanese', 'korean'],
  ]) {
    assert.deepEqual(parseLanguages(label), audio ? [audio] : [], label);
    assert.ok(parseSubtitleLanguages(label).includes(sub), label);
  }
  assert.ok(matchesTitle('Film.Deutsch.1080p', {name:'Film'}, 'movie'));
  assert.equal(matchesTitle('Film.Other.Deutsch.1080p', {name:'Film'}, 'movie'), false);
});

test('Best quality preset prioritizes remux then video and audio tags while classic keeps seed order', () => {
  const cfg = normalizeConfig(presetById('best').settings);
  assert.deepEqual(cfg.sortOrder, presetById('best').settings.sortOrder);
  assert.ok(cfg.sortOrder.every(key => SORT_KEYS.includes(key)));
  const list = enrich(['WEB-DL.DV.Atmos', 'REMUX', 'REMUX.HDR10Plus', 'REMUX.Dolby-Vision.DD', 'REMUX.DV.Atmos']
    .map((label, i) => ({ title: 'Film.2160p.' + label, seeders: 2 ** (8-i), infoHash: hash(String(i)) })));
  const order = cfg => sortStreams(list, cfg).map(x => x.infoHash[0]).join('');
  assert.equal(order(cfg), '43210');
  assert.equal(order(normalizeConfig({})), '01234');
});

test('DNS outage uses scoped TorBox library results, then rechecks global search', async t => {
  enableGlobal(t);
  const {torboxSearchMode, resetTorboxSearchState} = await import('./sources/torbox-search.js');
  resetTorboxSearchState();
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const mock = mockFetch([
    [/search-api/, () => {
      if (mock.calls.length === 1) throw new Error('fetch failed', {cause:{code:'ENOTFOUND'}});
      return ok;
    }],
    [/^https:\/\/api\.torbox\.app\/v1\/api\/downloads\/search\?/, (url, init) => {
      const row = {hash:hash('c'),name:'Show.S01E02.1080p',download_type:'torrent',size:10};
      return {success:true,data:init.headers.authorization==='Bearer user-a' ? [
        row, {...row,hash:hash('d'),name:'Show.S01E03'}, {...row,name:'Unrelated.S01E02'},
        {...row,download_type:'webdl'}, {...row,hash:'invalid'},
      ] : []};
    }],
  ]);
  t.after(()=>mock.restore());
  const run = key => search.tasks({type:'series', name:'Show', imdbId:'tt1000011', season:1, episode:2,
    user:{provider:'torbox',key}})[0].run();
  const first = await run('user-a');
  assert.equal(first.length,1);
  assert.equal(first[0].scope,'user');
  assert.equal(torboxSearchMode(),'library-fallback');
  assert.deepEqual(await run('user-b'),[]);
  assert.equal(mock.calls.length,3);
  const qs=new URL(mock.calls[1].url).searchParams;
  assert.equal(qs.get('query'),'Show');
  assert.equal(qs.get('cached'),'true');
  now += 901000;
  await run('user-a');
  assert.equal(torboxSearchMode(),'global');
  assert.match(mock.calls.at(-1).url,/search-api/);
});
