import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { ageText, archiveCleaner, findLeftovers, identity, leftoverCache, leftoverTools, parseTree, stoppable } from '../lib/leftovers.mjs';

const ME = 501;
const STARTED = 'Wed Dec 23 20:00:00 2026';
const NOW = Date.parse(STARTED) + 3 * 3600 * 1000;
const NOBODY = { uuid: '', local: '', keep: false };
const by = (uuid, local = 'local_' + uuid) => ({ uuid, local, keep: false });

const RECORDS = [
  { local: 'local_old', cli: 'old', title: 'Old work', archived: true },
  { local: 'local_open', cli: 'open', title: 'Open work', archived: false },
  { local: 'local_shut', cli: 'shut', title: 'Shut work', archived: false },
];

function found(rows, { live = [{ uuid: 'open', local: 'local_open', pid: 50 }], records = RECORDS, available = true } = {}) {
  const processes = new Map(rows.map(([pid, parent, command, , user = ME]) => [pid, { pid, parent, user, started: STARTED, command }]));
  const starters = new Map(rows.map(([pid, , , starter]) => [pid + '@' + STARTED, starter ?? NOBODY]));
  const desktop = Object.assign(new Map(records.map((r) => [r.local, r])), { available });
  return findLeftovers({ processes, starters, live: new Map(live.map((s) => [s.uuid, s])), running: new Set(live.map((s) => s.pid)), desktop, user: ME, self: 9, now: NOW });
}
const pids = (list) => list.map((l) => l.processes.map((p) => p.pid).sort((a, b) => a - b).join('+'));

test('a detached server of an archived session is found with its whole tree', () => {
  const list = found([[20, 1, 'npm run dev'], [21, 20, 'node /work/app/node_modules/.bin/vite', by('old')], [22, 21, '/work/app/esbuild --service', by('old')]]);
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].owner, list[0].title, list[0].archived, list[0].running, list[0].age], ['local_old', 'Old work', true, false, 3 * 3600 * 1000]);
  assert.deepEqual(pids(list), ['21+22']);
  assert.deepEqual(list[0].kinds, ['dev']);
});

test('only an archived session that is not running counts as archived', () => {
  const row = (who) => [[20, 1, 'node server.js', by(who)]];
  assert.equal(found(row('old'))[0].archived, true);
  assert.equal(found(row('old'), { live: [{ uuid: 'old', local: 'local_old', pid: 60 }] })[0].archived, false);
  assert.equal(found(row('open'))[0].archived, false);
  assert.equal(found(row('shut'))[0].archived, false);
  assert.equal(found(row('unknown'))[0].archived, false);
  assert.equal(found(row('old'), { available: false })[0].archived, false);
});

test('what still hangs below a running session or another program is not a leftover', () => {
  assert.deepEqual(found([[50, 1, '/opt/claude --resume', by('old')], [51, 50, '/bin/zsh -c x', by('old')], [52, 51, 'node server.js', by('old')]]), []);
  assert.deepEqual(found([[60, 1, '/Applications/Terminal.app/Contents/MacOS/Terminal'], [61, 60, '/bin/zsh'], [62, 61, 'node server.js', by('old')]]), []);
  assert.deepEqual(found([[70, 1, 'python3 runner.py'], [71, 70, 'node server.js', by('old')]]), []);
  assert.deepEqual(found([[71, 70, 'node server.js', by('old')]]), [], 'a parent missing from the reading');
});

test('shared tools, everyday apps, other users and kept processes are left alone', () => {
  for (const command of [
    'adb -L tcp:5037 fork-server server', 'tmux new -d', '/opt/homebrew/bin/watchman --foreground', '/opt/homebrew/opt/postgresql/bin/postgres -D /data', 'ssh-agent -s',
    '/opt/jdk/bin/java -Xmx2g org.gradle.launcher.daemon.bootstrap.GradleDaemon 9.9', '/opt/jdk/bin/java -cp x org.jetbrains.kotlin.daemon.KotlinCompileDaemon',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=9222', '/Applications/Claude.app/Contents/MacOS/Claude', '/Applications/Editor.app/Contents/MacOS/Editor --test', 'claude -p hello', '/usr/libexec/helperd',
  ]) assert.deepEqual(found([[20, 1, command, by('old')]]), [], command);
  assert.deepEqual(found([[20, 1, 'node server.js', by('old'), 0]]), []);
  assert.deepEqual(found([[20, 1, 'node server.js', { ...by('old'), keep: true }]]), []);
  assert.deepEqual(found([[9, 1, 'node scan.mjs', by('old')], [20, 9, 'ps -A', by('old')]]), []);
});

test('a test browser counts, also when it runs from the everyday app', () => {
  assert.deepEqual(found([[20, 1, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless --user-data-dir=/tmp/x', by('old')]])[0].kinds, ['browser']);
});

test('one shared tool or one process of another session below it saves the whole tree', () => {
  const top = [20, 1, '/bin/zsh -c x', by('old')];
  assert.equal(found([top, [21, 20, 'node server.js', by('old')]]).length, 1);
  assert.deepEqual(found([top, [21, 20, 'node server.js', by('old')], [22, 20, 'adb fork-server', by('old')]]), []);
  assert.deepEqual(found([top, [21, 20, 'node server.js', by('open')]]), []);
  assert.deepEqual(found([top, [50, 20, '/opt/claude --resume', by('open')]]), []);
});

test('the process list keeps the exact start of every process', () => {
  const tree = parseTree('   20     1   501 Wed Dec 23 20:00:00 2026     node server.js --port 3\n  junk\n');
  assert.deepEqual([...tree.values()], [{ pid: 20, parent: 1, user: 501, started: STARTED, command: 'node server.js --port 3' }]);
  assert.equal(identity(tree.get(20) ?? { pid: 0, started: '' }), '20@' + STARTED);
});

test('the clean-up waits for a second look and stops only what archived sessions left', async () => {
  const leftover = (id, archived) => ({ id, owner: id, title: 'Work ' + id, cli: id, running: false, archived, kinds: ['dev'], program: 'node', age: 0, processes: [{ pid: 1, started: '' }] });
  const looks = [[leftover('a', true), leftover('b', false)], [leftover('a', true), leftover('b', false), leftover('c', true)], [leftover('c', false)], [leftover('c', true)]];
  const stopped = [], lines = [];
  const sweep = archiveCleaner({ read: async () => looks.shift() ?? [], stop: async (list) => { stopped.push(list.map((l) => l.id).join()); }, log: (line) => lines.push(line) });
  await sweep();
  assert.deepEqual(stopped, []);
  await sweep();
  assert.deepEqual(stopped, ['a']);
  await sweep();
  await sweep();
  assert.deepEqual(stopped, ['a'], 'a session that was opened again starts over');
  assert.deepEqual(lines, ['stopped dev (1 processes) of the archived session "Work a"']);
});

test('ages read like a person would say them', () => {
  assert.deepEqual([10, 59 * 60000, 60 * 60000, 47 * 3600000, 50 * 3600000].map(ageText), ['1 min', '59 min', '1 h', '47 h', '2 days']);
});

test('what a Stop button stops is named by exactly what was on screen', () => {
  const piece = (id, owner, age = 2 * 3600000) => ({ id, owner, title: '', cli: '', running: true, archived: false, kinds: ['dev'], program: 'node', age, processes: [] });
  const idOf = (list) => stoppable(list).get('a')?.id;
  assert.equal(idOf([piece('1', 'a'), piece('2', 'a'), piece('3', 'b')]), idOf([piece('2', 'a'), piece('1', 'a')]));
  assert.notEqual(idOf([piece('1', 'a')]), idOf([piece('1', 'a'), piece('2', 'a')]));
  assert.equal(idOf([piece('1', 'a', 1000)]), undefined);
});

test('the page never waits for a look at leftovers, and one look serves many pages', async () => {
  let now = 0, looks = 0;
  const cache = leftoverCache({ read: async () => { looks++; return [{ id: String(looks), owner: '', title: '', cli: '', running: false, archived: false, kinds: [], program: '', age: 0, processes: [] }]; }, clock: () => now });
  assert.deepEqual(cache.recent(), []);
  assert.deepEqual(cache.recent(), []);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cache.recent()[0].id, '1');
  now = 13000;
  assert.equal(cache.recent()[0].id, '1');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cache.recent()[0].id, '2');
  assert.equal(looks, 2);
});

test('the age counts from when a process was let go, not from when it started', async () => {
  const start = Date.parse(STARTED), hour = 3600 * 1000;
  const server = (pid, parent) => `${pid} ${parent} 501 ${STARTED} node server${pid}.js`;
  const session = `50 1 501 ${STARTED} /opt/claude --resume`, shell = `30 1 501 ${STARTED} /bin/zsh -c x`;
  let now = start + 5 * hour;
  let tree = [session, server(20, 50), server(21, 1), shell, server(31, 30)];
  const tools = leftoverTools({ readTree: async () => parseTree(tree.join('\n')), readStarters: async (list) => new Map(list.map((pid) => [pid, by('open')])), clock: () => now, user: ME, self: 9 });
  const live = new Map([['open', { uuid: 'open', local: 'local_open', pid: 50 }]]), desktop = Object.assign(new Map(RECORDS.map((r) => [r.local, r])), { available: true });
  const ages = async () => Object.fromEntries((await tools.read({ live, running: new Set([50]), desktop })).map((l) => [l.id.split('@')[0], l.age / hour]));
  assert.deepEqual(await ages(), { 21: 5, 30: 5 });
  now += hour;
  tree = [session, server(20, 1), server(21, 1), server(31, 1)];
  assert.deepEqual(await ages(), { 20: 0, 21: 6, 31: 6 });
  now += hour;
  assert.deepEqual(await ages(), { 20: 1, 21: 7, 31: 7 });
});

test('a reused process number is never stopped', async () => {
  const signals = [];
  const tools = leftoverTools({ readTree: async () => parseTree('20 1 501 Wed Dec 23 21:00:00 2026 vim'), signal: (pid, name) => signals.push(pid + name), pause: async () => {} });
  await tools.stop([{ processes: [{ pid: 20, started: STARTED }] }]);
  assert.deepEqual(signals, []);
});

test('a real leftover is found, stopped politely, then by force, and nothing else is', { timeout: 60000 }, async () => {
  const run = (code, env) => spawn(process.execPath, ['-e', code], { detached: true, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, SESSION_ORCHESTRATOR_KEEP: '', ...env } });
  const ready = (child) => new Promise((resolve) => child.stdout.once('data', resolve));
  const over = (child) => new Promise((resolve) => child.once('exit', (code, signal) => resolve(signal ?? code)));
  const polite = "process.on('SIGTERM', () => process.exit(7)); console.log('up'); setInterval(() => {}, 1000);";
  const deaf = "process.on('SIGTERM', () => {}); console.log('up'); setInterval(() => {}, 1000);";
  const mine = { CLAUDE_CODE_SESSION_ID: 'old', CLAUDE_CODE_HOST_SESSION_ID: 'local_old' };
  const children = [run(polite, mine), run(deaf, mine), run(polite, { ...mine, SESSION_ORCHESTRATOR_KEEP: '1' }), run(polite, { CLAUDE_CODE_SESSION_ID: 'open', CLAUDE_CODE_HOST_SESSION_ID: 'local_open' })];
  try {
    await Promise.all(children.map(ready));
    const tools = leftoverTools({ self: -1, reapers: new Set([process.pid]) });
    const desktop = Object.assign(new Map(RECORDS.map((r) => [r.local, r])), { available: true });
    const list = (await tools.read({ live: new Map(), running: new Set(), desktop })).filter((l) => l.archived);
    assert.deepEqual(pids(list).sort(), [String(children[0].pid), String(children[1].pid)].sort());
    const ends = Promise.all([over(children[0]), over(children[1])]);
    await tools.stop(list);
    assert.deepEqual(await ends, [7, 'SIGKILL']);
    assert.deepEqual(children.slice(2).map((c) => c.exitCode ?? c.signalCode), [null, null]);
  } finally {
    for (const child of children) child.kill('SIGKILL');
  }
});
