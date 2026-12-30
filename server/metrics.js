// In-memory counters and latency samples for /metrics and /health.

const counters = new Map();
const samples = new Map(); // name -> number[] (last 500)
const sourceEvents = new Map(); // id -> { lastSuccessAt: number|null, lastFailureAt: number|null } (logical)
const upstreamEvents = new Map(); // id -> { lastSuccessAt: number|null, lastFailureAt: number|null } (real HTTP)
const startedAt = Date.now();

export function inc(name, by = 1) {
  counters.set(name, (counters.get(name) || 0) + by);
  if (by > 0) {
    const up = /^source\.(.+)\.(upstream_ok|upstream_fail)$/.exec(name);
    if (up) {
      let ev = upstreamEvents.get(up[1]);
      if (!ev) upstreamEvents.set(up[1], (ev = { lastSuccessAt: null, lastFailureAt: null }));
      if (up[2] === 'upstream_ok') ev.lastSuccessAt = Date.now();
      else ev.lastFailureAt = Date.now();
      return;
    }
    const m = /^source\.(.+)\.(ok|fail)$/.exec(name);
    if (m) {
      let ev = sourceEvents.get(m[1]);
      if (!ev) sourceEvents.set(m[1], (ev = { lastSuccessAt: null, lastFailureAt: null }));
      if (m[2] === 'ok') ev.lastSuccessAt = Date.now();
      else ev.lastFailureAt = Date.now();
    }
  }
}

export function observe(name, ms) {
  let arr = samples.get(name);
  if (!arr) samples.set(name, (arr = []));
  arr.push(ms);
  if (arr.length > 500) arr.shift();
}

export function sourceTimestamps() {
  const out = {};
  for (const [id, ev] of sourceEvents) {
    out[id] = { lastSuccessAt: ev.lastSuccessAt, lastFailureAt: ev.lastFailureAt };
  }
  return out;
}

export function upstreamSourceTimestamps() {
  const out = {};
  for (const [id, ev] of upstreamEvents) {
    out[id] = { lastSuccessAt: ev.lastSuccessAt, lastFailureAt: ev.lastFailureAt };
  }
  return out;
}

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] : null);

export function snapshot() {
  const latency = {};
  for (const [name, arr] of samples) {
    const s = [...arr].sort((a, b) => a - b);
    latency[name] = { count: s.length, p50: pct(s, 50), p95: pct(s, 95), max: s.at(-1) ?? null };
  }
  return { uptimeSec: Math.round((Date.now() - startedAt) / 1000), counters: Object.fromEntries([...counters].sort()), latencyMs: latency };
}

export function resetMetrics() {
  counters.clear();
  samples.clear();
  sourceEvents.clear();
  upstreamEvents.clear();
}
