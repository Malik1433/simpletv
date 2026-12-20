import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('deployment gates, backup, repeat run and rollback', {
  skip: process.platform !== 'linux'
}, () => {
  execFileSync('bash', [fileURLToPath(new URL('../ops/test-deploy.sh', import.meta.url))], { stdio: 'inherit' });
});

test('PM2 staging, CI gate, changes, directory exchange and rollback', {
  skip: process.platform !== 'linux'
}, () => {
  execFileSync('python3', ['-B', fileURLToPath(new URL('../ops/test-pm2.py', import.meta.url))], { stdio: 'inherit' });
});
