import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockFetch, quiet, hash } from './test/fetch-mock.js';
import { findTorrents } from './sources/index.js';
import { getStreams } from './addon.js';
import { normalizeConfig } from './config.js';
import { getDb, openDb } from './db.js';
import { snapshot } from './metrics.js';

const row = (n, lang = 'English', res = '2160p') => ({
  infoHash: hash(n), title: 'Fixture.2024.' + res + '.' + lang + '.WEB-DL.G' + n + '.mkv',
  size: 1e9, seeders: 10, source: 'Test',
});
const meta = () => ({ meta: { name: 'Fixture', year: 2024 } });

test('overlapping previews share public work but isolate private results and persist only the complete public set', async t => {
  const mock = mockFetch([[/cinemeta/, meta]]);
  t.after(() => mock.restore());
  const db = openDb(':memory:');
  t.after(() => db.close());
  let publicCalls = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const timer = setTimeout(release, 3000);
  t.after(() => { clearTimeout(timer); release(); });
  const sources = [
    { id: 'public', tasks: ctx => {
      assert.equal(ctx.user, null);
      publicCalls++;
      return [{ run: async () => [row('1'), row('2')] }, { run: async () => { await gate; return [row('3')]; } }];
    } },
    { id: 'private', perUser: true, tasks: ctx => [{ run: async () => [row(ctx.user.key)] }] },
  ];
  const id = 'tt7100011';
  const ask = key => findTorrents('movie', id, { db, sources, user:{key}, previewMs: 20 });
  const [a,b] = await Promise.all([ask('a'), ask('b')]);
  const ids = batch => batch.torrents.map(r => r.infoHash[0]).sort().join('');
  assert.equal(publicCalls, 1);
  assert.equal(ids(a), '12a');
  assert.equal(ids(b), '12b');
  assert.equal(db.torrents.listForStremId(id).length, 0);
  release();
  assert.equal(ids(await a.complete), '123a');
  assert.equal(ids(await b.complete), '123b');
  assert.equal(ids({torrents: db.torrents.listForStremId(id)}), '123');
});

const enableGlobal = (t) => {
  const prev = process.env.TORBOX_SEARCH_MODE;
  process.env.TORBOX_SEARCH_MODE = 'global';
  t.after(() => { if (prev === undefined) delete process.env.TORBOX_SEARCH_MODE; else process.env.TORBOX_SEARCH_MODE = prev; });
};

for (const scenario of ['ready', 'language', 'resolution', 'wrong-file', 'custom']) {
  test('warm TorBox preview respects ' + scenario, async t => {
    quiet(t);
    enableGlobal(t);
    const id = 'tt710002' + ['ready','language','resolution','wrong-file','custom'].indexOf(scenario);
    const rows = ['1','2','3'].map(n => row(n, scenario === 'language' ? 'English' : 'German', scenario === 'resolution' ? '720p' : '2160p'));
    const late = row('4','German');
    const db = getDb();
    db.torrents.saveForStremId(id, rows);
    db.scrapes.record(id, rows.length);
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const timer = setTimeout(release, 2500);
    t.after(() => { clearTimeout(timer); release(); });
    const mock = mockFetch([
      [/cinemeta/, meta],
      [/search-api/, async () => {
        await gate;
        return { success: true, data: { torrents: [{ hash: late.infoHash, raw_title: late.title, size: late.size }] } };
      }],
      [/checkcached/, url => {
        if (scenario !== 'ready') release();
        return { data: [...rows,late].filter(r => url.includes(r.infoHash)).map(r => ({
          hash: r.infoHash, files: [{ id: 1, name: scenario === 'wrong-file' && r !== late ? 'Cartoon.2024.mkv' : r.title, size: r.size }],
        })) };
      }],
    ]);
    t.after(() => mock.restore());
    const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'fixture-' + scenario, disableUncached: true,
      preferredLang: ['german'], sortOrder: scenario === 'custom' ? ['size'] : [] });
    let partial = false;
    if (scenario === 'custom') release();
    const streams = await getStreams({ type: 'movie', id, cfg, baseUrl: 'https://test.invalid', onPartial: () => { partial = true; } });
    release();
    assert.equal(partial, scenario === 'ready');
    assert.equal(streams.some(s => s.title.includes('G4.mkv')), !partial);
    assert.ok(streams.every(s => s.behaviorHints.cached));
    if (scenario === 'wrong-file') assert.equal(streams.length, 1);
    if (partial) assert.equal(streams.length, 3);
    assert.ok(snapshot().latencyMs['stream.warm']);
  });
}

test('one late public result cannot block three verified files and is saved for the next request', async t => {
  quiet(t);
  enableGlobal(t);
  const id = 'tt7100050';
  const rows = ['1','2','3'].map(n => row(n, 'English', '1080p'));
  const late = row('4','English');
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const timer = setTimeout(release, 4500);
  t.after(() => { clearTimeout(timer); release(); });
  const mock = mockFetch([
    [/cinemeta/, meta],
    [/torrentio/, () => ({ streams: rows })],
    [/search-api/, () => ({ success: true, data: { torrents: [] } })],
    [/zilean/, async () => {
      await gate;
      return [{ info_hash: late.infoHash, raw_title: late.title, size: late.size }];
    }],
    [/list_movies/, () => ({ status: 'ok', data: { movies: [] } })],
    [/checkcached/, url => ({ data: [...rows,late].filter(r => url.includes(r.infoHash)).map(r => ({
      hash: r.infoHash, files: [{ id: 1, name: r.title, size: r.size }],
    })) })],
  ]);
  t.after(() => mock.restore());
  const cfg = normalizeConfig({ provider: 'torbox', providerKey: 'fixture-straggler', disableUncached: true, preferredLang: ['english'] });
  const request = { type: 'movie', id, cfg, baseUrl: 'https://test.invalid' };
  let partial = false;
  const early = await getStreams({ ...request, onPartial: () => { partial = true; } });
  assert.equal(partial, true);
  assert.equal(early.length, 3);
  assert.ok(early.every(s => s.behaviorHints.cached));
  assert.equal(getDb().torrents.listForStremId(id).length, 0);
  release();
  await new Promise(resolve => setImmediate(resolve));
  const later = await getStreams(request);
  assert.equal(later.length, 4);
  assert.match(later[0].title, /2160p/);
  assert.equal(getDb().torrents.listForStremId(id).length, 4);
});

test('late-only public matches stay pending, then become available without storing an empty snapshot', async t => {
  const id = 'tt7100059';
  const db = openDb(':memory:');
  t.after(() => db.close());
  const mock = mockFetch([[/cinemeta/, meta]]);
  t.after(() => mock.restore());
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const timer = setTimeout(release, 4000);
  t.after(() => {clearTimeout(timer);release();});
  const sources = [{id:'slow', tasks:()=>[{run:async()=>{await gate; return [row('7')];}}]}];
  const options = {db, sources, user:{provider:'torbox'}, previewMs:100};
  const first = await findTorrents('movie',id,options);
  assert.equal(first.partial,true);
  assert.equal(first.torrents.length,0);
  assert.equal(db.scrapes.get(id),null);
  release();
  await new Promise(resolve => setImmediate(resolve));
  const later = await findTorrents('movie',id,options);
  assert.equal(later.mode,'warm');
  assert.equal(later.torrents[0].infoHash,hash('7'));
});
