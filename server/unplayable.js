// A failed file selection applies to one account and one content ID only.
// Do not suppress a whole season pack or penalize temporary network failures.
const invalid = new Map();
export function noteInvalidFile(tag, id, hash, now = Date.now()) {
  const key = tag + '/' + id + '/' + hash;
  invalid.delete(key);
  invalid.set(key, now + 10 * 60_000);
  if (invalid.size > 5000) invalid.delete(invalid.keys().next().value);
}
export function invalidFile(tag, id, hash, now = Date.now()) {
  const key = tag + '/' + id + '/' + hash;
  const until = invalid.get(key);
  if (until > now) return true;
  if (until) invalid.delete(key);
  return false;
}
