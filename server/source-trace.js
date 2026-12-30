// Source-scoped HTTP execution telemetry via AsyncLocalStorage.
// Zero dependency on source plugins, http.js, or ssrf.js to avoid import cycles.
import { AsyncLocalStorage } from 'node:async_hooks';
import { inc, observe } from './metrics.js';

const sourceTrace = new AsyncLocalStorage();

export function getSourceTrace() {
  return sourceTrace.getStore() || null;
}

export function runWithSourceTrace(sourceId, fn) {
  const ctx = {
    sourceId,
    guardSpan: null,
    httpRecorded: false,
    httpFailed: false,
    cooldownRecorded: false,
    rateLimitRecorded: false,
    parseRecorded: false,
    validationRecorded: false,
    coalescedFailed: false,
  };
  return sourceTrace.run(ctx, () => fn(ctx));
}

export function runWithGuardSpan(span, fn) {
  const ctx = sourceTrace.getStore();
  if (!ctx) return fn();
  return sourceTrace.run({ ...ctx, guardSpan: span }, fn);
}

export function recordUpstreamAttempt(sourceId, ms, ok) {
  const elapsed = Math.max(0, ms);
  inc(`source.${sourceId}.attempts`);
  inc(`source.${sourceId}.${ok ? 'upstream_ok' : 'upstream_fail'}`);
  observe(`source.${sourceId}`, elapsed);
  observe(`source.${sourceId}.upstream`, elapsed);
  observe(`source.${sourceId}.${ok ? 'ok' : 'fail'}`, elapsed);
}

export async function traceHttpExecution(fn) {
  const ctx = sourceTrace.getStore();
  if (!ctx) return fn();
  ctx.httpRecorded = true;
  if (ctx.guardSpan) ctx.guardSpan.httpRecorded = true;
  const started = Date.now();
  try {
    const out = await fn();
    recordUpstreamAttempt(ctx.sourceId, Date.now() - started, true);
    return out;
  } catch (err) {
    ctx.httpFailed = true;
    recordUpstreamAttempt(ctx.sourceId, Date.now() - started, false);
    throw err;
  }
}

export function noteSourceCacheHit(ms = 0) {
  const ctx = sourceTrace.getStore();
  if (!ctx) return;
  if (ctx.guardSpan) ctx.guardSpan.cacheOrCoalesced = true;
  inc(`source.${ctx.sourceId}.cache_hit`);
  observe(`source.${ctx.sourceId}.cache_hit`, Math.max(0, ms));
}

export const recordSourceCacheHit = noteSourceCacheHit;

export async function awaitCoalesced(promise) {
  const ctx = sourceTrace.getStore();
  if (!ctx) return promise;
  if (ctx.guardSpan) ctx.guardSpan.cacheOrCoalesced = true;
  const t0 = Date.now();
  try {
    const out = await promise;
    inc(`source.${ctx.sourceId}.coalesced`);
    observe(`source.${ctx.sourceId}.coalesced`, Math.max(0, Date.now() - t0));
    return out;
  } catch (err) {
    if (err?.code !== 'SEARCH_COOLDOWN') {
      ctx.coalescedFailed = true;
      inc(`source.${ctx.sourceId}.coalesced`);
      observe(`source.${ctx.sourceId}.coalesced`, Math.max(0, Date.now() - t0));
    }
    throw err;
  }
}

export function recordSourceQueueWait(ms) {
  const ctx = sourceTrace.getStore();
  if (!ctx || !(ms > 0)) return;
  inc(`source.${ctx.sourceId}.queue_wait`);
  observe(`source.${ctx.sourceId}.queue_wait`, ms);
}

export function recordSourceCooldownSkip(ms = 0) {
  inc('source.cooldown_skip');
  const ctx = sourceTrace.getStore();
  if (!ctx) return;
  ctx.cooldownRecorded = true;
  if (ctx.guardSpan) ctx.guardSpan.blockedBeforeHttp = true;
  inc(`source.${ctx.sourceId}.cooldown_skip`);
  observe(`source.${ctx.sourceId}.cooldown_skip`, Math.max(0, ms));
}

export function recordSourceRateLimited() {
  const ctx = sourceTrace.getStore();
  if (!ctx) return;
  ctx.rateLimitRecorded = true;
  if (ctx.guardSpan) ctx.guardSpan.blockedBeforeHttp = true;
  inc(`source.${ctx.sourceId}.rate_limited`);
}

export function recordSourceValidationError() {
  const ctx = sourceTrace.getStore();
  if (!ctx) return;
  ctx.validationRecorded = true;
  if (ctx.guardSpan) ctx.guardSpan.blockedBeforeHttp = true;
  inc(`source.${ctx.sourceId}.validation_error`);
}

export function recordSourceParseError() {
  const ctx = sourceTrace.getStore();
  if (!ctx) return;
  ctx.parseRecorded = true;
  inc(`source.${ctx.sourceId}.parse_error`);
}
