process.env.DB_PATH = ':memory:';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { observe, resetMetrics, snapshot } from './metrics.js';

test('metrics p95 uses nearest-rank and bounded samples', () => {
  resetMetrics();
  for (let i = 1; i <= 20; i++) observe('probe', i);
  assert.deepEqual(snapshot().latencyMs.probe, { count: 20, p50: 10, p95: 19, max: 20 });
  for (let i = 21; i <= 600; i++) observe('probe', i);
  assert.equal(snapshot().latencyMs.probe.count, 500);
  assert.equal(snapshot().latencyMs.probe.p95, 575);
  resetMetrics();
});
