// Every preset on the configure page must survive the server's normalizeConfig unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS } from '../web/src/presets.js';
import { normalizeConfig } from './config.js';
import { LANGUAGES } from './parse.js';

test('presets are valid server configs', () => {
  assert.ok(PRESETS.length >= 4);
  for (const p of PRESETS) {
    const n = normalizeConfig({ provider: 'torbox', providerKey: 'fake', ...p.settings });
    assert.deepEqual(n.resolutions, p.settings.resolutions, p.id);
    assert.deepEqual(n.excludedQualities, p.settings.excludedQualities, p.id);
    for (const l of p.settings.preferredLang) assert.ok(LANGUAGES[l], `${p.id}: unknown language ${l}`);
    assert.equal(n.langFirst, p.settings.langFirst, p.id);
    assert.equal(n.disableUncached, p.settings.disableUncached, p.id);
  }
  assert.equal(new Set(PRESETS.map((p) => p.id)).size, PRESETS.length, 'unique ids');
});
