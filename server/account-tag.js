// Process-local caches and quotas must never depend on fragments of API keys.
import { createHmac, randomBytes } from 'node:crypto';

const salt = randomBytes(32);
export function accountTag(provider, key) {
  return createHmac('sha256', salt).update(JSON.stringify([provider, key])).digest('hex');
}
