import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCAN = join(dirname(fileURLToPath(import.meta.url)), '..', 'scan.mjs');
const SLOW_START_MS = 6000;

const freePort = () => new Promise((resolve) => {
  const server = createServer();
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    server.close(() => resolve(address && typeof address === 'object' ? address.port : 0));
  });
});

function ensure(home, port, inServer) {
  const hook = `if (!process.argv.includes('--ensure')) { const { writeFileSync } = await import('node:fs'); writeFileSync(process.env.PID_FILE, String(process.pid)); ${inServer} }`;
  const env = { ...process.env, HOME: home, PID_FILE: join(home, 'pid'), NODE_OPTIONS: '--import=data:text/javascript,' + encodeURIComponent(hook) };
  return new Promise((resolve) => {
    const started = Date.now();
    execFile(process.execPath, [SCAN, '--ensure', '--port', String(port)], { env }, (error, stdout) => resolve({ error, stdout, ms: Date.now() - started }));
  });
}

test('--ensure waits for a server that is slow to start', async () => {
  const home = mkdtempSync(join(tmpdir(), 'so-ensure-'));
  const port = await freePort();
  try {
    const { stdout } = await ensure(home, port, `await new Promise((r) => setTimeout(r, ${SLOW_START_MS}));`);
    assert.match(stdout, new RegExp(`is running at http://127.0.0.1:${port}`));
  } finally {
    process.kill(Number(readFileSync(join(home, 'pid'), 'utf8')));
    rmSync(home, { recursive: true, force: true });
  }
});

test('--ensure stops waiting as soon as the server has quit', async () => {
  const home = mkdtempSync(join(tmpdir(), 'so-ensure-'));
  try {
    const { stdout, ms } = await ensure(home, await freePort(), 'process.exit(1);');
    assert.match(stdout, /could not start session-orchestrator/);
    assert.ok(ms < 45000, `gave up after ${ms} ms`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
