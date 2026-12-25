// Logging with secrets removed. Use log.warn / log.error instead of console.*.

const PATTERNS = [
  // Query parameters that carry keys.
  [/(\b(?:token|apikey|api_key|api_password|key|password|agent_key)=)[^&\s]+/gi, '$1[redacted]'],
  // Authorization headers.
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[redacted]'],
  // Legacy base64 JSON configs in URL paths ({"... -> eyJ...).
  [/eyJ[A-Za-z0-9_-]{16,}={0,2}/g, '[config]'],
  // Stored config ids: keep a short prefix so logs can still be correlated.
  [/\bc_([A-Za-z0-9_-]{4})[A-Za-z0-9_-]{18}(?:\.[A-Za-z0-9_-]+){0,3}(?![A-Za-z0-9_-])/g, 'c_$1…'],
];

export function redact(value) {
  if (value instanceof Error) return redact(value.message);
  if (typeof value !== 'string') {
    try {
      return value === undefined ? '' : redact(JSON.stringify(value));
    } catch {
      return '[unserializable]';
    }
  }
  return PATTERNS.reduce((s, [re, rep]) => s.replace(re, rep), value);
}

export const log = {
  info: (...args) => console.log(...args.map(redact)),
  warn: (...args) => console.warn(...args.map(redact)),
  error: (...args) => console.error(...args.map(redact)),
};
