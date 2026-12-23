import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentPlist, isNewer, stableNode, versionOf } from '../lib/service.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('versions compare by number', () => {
  assert.equal(isNewer('0.1.10', '0.1.9'), true);
  assert.equal(isNewer('0.2.0', '0.1.99'), true);
  assert.equal(isNewer('0.1.9', '0.1.10'), false);
  assert.equal(isNewer('0.1.9', '0.1.9'), false);
  assert.equal(isNewer('0.1.9', versionOf('/nowhere')), true);
});

test('the launch agent escapes what it is given', () => {
  const text = agentPlist({ label: 'a', command: ['node', '/x & y/<b>'], path: '/bin', log: '/log' });
  assert.match(text, /<string>node<\/string><string>\/x &amp; y\/&lt;b&gt;<\/string>/);
  assert.match(text, /<key>RunAtLoad<\/key><true\/>\n<key>KeepAlive<\/key><true\/>/);
});

test('the launch agent uses the node that survives an update', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'so-node-')));
  try {
    for (const folder of ['v1', 'other', 'bin']) mkdirSync(join(home, folder));
    writeFileSync(join(home, 'v1', 'node'), '');
    writeFileSync(join(home, 'other', 'node'), '');
    symlinkSync(join(home, 'v1', 'node'), join(home, 'bin', 'node'));
    assert.equal(stableNode(join(home, 'v1', 'node'), ['other', 'bin'].map((f) => join(home, f)).join(':')), join(home, 'bin', 'node'));
    assert.equal(stableNode(join(home, 'v1', 'node'), join(home, 'other')), join(home, 'v1', 'node'));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('a server that rests reads again for the first request', { timeout: 60000 }, async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'so-rest-')));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const server = spawn(process.execPath, [join(ROOT, 'scan.mjs'), '--port', String(port), '--rest-after', '0.1'], { env: { ...process.env, HOME: home }, stdio: ['ignore', 'pipe', 'ignore'] });
  const state = async () => (await fetch(`http://127.0.0.1:${port}/state.json`)).json();
  try {
    await new Promise((resolve) => server.stdout.once('data', resolve));
    assert.equal((await state()).agents.length, 0);
    await new Promise((resolve) => setTimeout(resolve, 4500));
    const folder = join(home, '.claude', 'projects', '-work-app');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'new-session.jsonl'), JSON.stringify({ type: 'user', cwd: '/work/app', message: { content: 'hello' } }) + '\n');
    const seen = await state();
    assert.equal(seen.agents.length, 1);
    assert.deepEqual(seen.events.filter((e) => e.kind === 'join'), []);
  } finally {
    server.kill();
    rmSync(home, { recursive: true, force: true });
  }
});

test('--install copies the app, starts it at login and --ensure updates only an older copy', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'so-install-')));
  const bin = join(home, 'bin'), app = join(home, '.session-orchestrator', 'app'), calls = join(home, 'calls');
  mkdirSync(bin);
  writeFileSync(join(bin, 'launchctl'), `#!/bin/sh\necho "$1" >> '${calls}'\n`);
  writeFileSync(join(bin, 'lsof'), '#!/bin/sh\nexit 1\n');
  for (const name of ['launchctl', 'lsof']) chmodSync(join(bin, name), 0o755);
  const env = { ...process.env, HOME: home, PATH: bin + ':' + process.env.PATH };
  const node = (code) => execFileSync(process.execPath, ['--input-type=module', '-e', code], { env }).toString().trim();
  const service = JSON.stringify('file://' + join(ROOT, 'lib', 'dashboard-service.mjs'));
  const current = (port) => node(`const s = await import(${service}); console.log(await s.keepDashboardCurrent(${JSON.stringify(ROOT)}, ${port}));`);
  const started = () => readFileSync(calls, 'utf8').split('\n').filter((c) => c === 'bootstrap').length;
  try {
    node(`const s = await import(${service}); await s.installDashboard(${JSON.stringify(ROOT)}, 7788);`);
    const plist = readFileSync(join(home, 'Library', 'LaunchAgents', 'com.marginsystems.session-orchestrator.dashboard.plist'), 'utf8');
    assert.ok(plist.includes(`<string>${join(app, 'scan.mjs')}</string><string>--clean-up</string><string>--port</string><string>7788</string>`));
    for (const file of ['index.html', 'package.json', 'scan.mjs', 'lib/live.mjs', 'office/load.js']) assert.ok(existsSync(join(app, file)), file);
    assert.equal(started(), 1);
    assert.equal(current(7788), 'true');
    assert.equal(started(), 1);
    writeFileSync(join(app, 'package.json'), '{"version":"0.0.1"}');
    assert.equal(current(7788), 'true');
    assert.equal(started(), 2);
    assert.equal(versionOf(app), versionOf(ROOT));
    assert.equal(current(7799), 'false');
    const counted = await new Promise((resolve) => execFile(process.execPath, [join(app, 'scan.mjs'), '--once'], { env }, (error, stdout) => resolve(error ? String(error) : stdout)));
    assert.match(counted, /^rooms=0 agents=0/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
