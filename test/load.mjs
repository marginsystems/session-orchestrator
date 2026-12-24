import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { kindLabel, kindOf, programName } from '../lib/activity.mjs';
import { cpuPercent, loadReader, ownerByFolder, ownersByTree, parseProcesses, readStarters } from '../lib/processes.mjs';
import { loadText, loadView } from '../lib/load.mjs';
import { sidebarSections } from '../lib/sections.mjs';
import { desktopSessions, roomId } from '../lib/sessions.mjs';

const GB = 1024 ** 3, MB = 1024 ** 2;
const ME = 501;
const row = (pid, parent, percent, megabytes, time, command, user = ME) => `${pid} ${parent} ${user} ${percent} ${megabytes * 1024} ${time} ${command}`;
const settings = { order: new Array(), anonymize: false, titles: false, speed: 1, sound: false, onboardedAt: null, streamer: false, onAir: new Array() };

const COMMANDS = [
  ['node /work/app/node_modules/.bin/vitest run', 'tests'],
  ['node (vitest 3)', 'tests'],
  ['npm run test:unit', 'tests'],
  ['node --test test/unit.mjs', 'tests'],
  ['node test/check.mjs', 'tests'],
  ['node /work/app/node_modules/@playwright/test/cli.js test', 'tests'],
  ['/usr/bin/python3 -m pytest -q', 'tests'],
  ['cargo test --all', 'tests'],
  ['/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild -scheme App test', 'tests'],
  ['node /work/app/node_modules/.bin/next build', 'build'],
  ['npm run build', 'build'],
  ['node /work/app/node_modules/.bin/tsc -p .', 'build'],
  ['rustc --crate-name app', 'build'],
  ['node /work/app/node_modules/.bin/tsc --noEmit', 'check'],
  ['node /work/app/node_modules/.bin/eslint .', 'check'],
  ['node /work/app/node_modules/.bin/vite', 'dev'],
  ['node /work/app/node_modules/vite/bin/vite.js build', 'build'],
  ['next-server (v15.1.0)', 'dev'],
  ['npm run dev', 'dev'],
  ['node /work/app/node_modules/.bin/wrangler dev', 'dev'],
  ['npm ci', 'install'],
  ['ffmpeg -i in.mp4 out.mp4', 'video'],
  ['git fetch origin', ''],
  ['node /opt/tools/bin/mergestorm run -- npm test', 'remote'],
  ['node /opt/tools/bin/mergestorm run --fetch out/** -- npx playwright test --headless', 'remote'],
  ['node /opt/tools/bin/mergestorm stack watch 12', ''],
  ['/cache/ms-playwright/chrome-headless-shell --type=renderer', 'browser'],
  ['/bin/zsh -c npm run test && npm run build', ''],
  ['npm exec @playwright/mcp@latest', ''],
  ['node /work/tools/server.mjs', ''],
  ['/work/app/node_modules/@esbuild/darwin-arm64/bin/esbuild --service=0.25.0 --ping', ''],
];

test('commands are recognised by what they do', () => {
  assert.deepEqual(COMMANDS.map(([command]) => [command, kindOf(command)]), COMMANDS);
  for (const [, kind] of COMMANDS) assert.equal(kindLabel(kind) !== '', kind !== '');
  assert.equal(programName('/opt/tools/bin/python3.12 job.py --token=secret'), 'python3.12');
});

test('process lines are parsed on macOS and Linux', () => {
  const found = parseProcesses([row(10, 1, 12.5, 100, '1:02.50', 'node server.mjs --flag "a b"'), row(11, 10, 0, 1, '2-01:00:05', 'sleep 5'), 'not a process'].join('\n'));
  assert.deepEqual(found.get(10), { pid: 10, parent: 1, user: ME, percent: 12.5, memory: 100 * 1024 * 1024, used: 62.5, name: 'node server.mjs --flag "a b"' });
  assert.equal(found.get(11)?.used, 2 * 86400 + 3605);
  assert.equal(found.size, 2);
});

test('a process belongs to the closest session above it', () => {
  const processes = parseProcesses([row(1, 0, 0, 1, '0:01', 'launchd'), row(10, 1, 0, 1, '0:01', 'claude'), row(11, 10, 0, 1, '0:01', 'zsh'), row(20, 11, 0, 1, '0:01', 'claude'), row(21, 20, 0, 1, '0:01', 'node'), row(30, 1, 0, 1, '0:01', 'node')].join('\n'));
  const owners = ownersByTree(processes, new Map([[10, 'outer'], [20, 'inner']]));
  assert.deepEqual([10, 11, 20, 21, 30, 1].map((pid) => owners.get(pid)), ['outer', 'outer', 'inner', 'inner', '', '']);
});

test('a folder picks the deepest session, and a shared folder is nobody\'s alone', () => {
  const sessions = [{ uuid: 'root', cwd: '/work/app' }, { uuid: 'tree', cwd: '/work/app/.claude/worktrees/fix' }, { uuid: 'a', cwd: '/work/docs' }, { uuid: 'b', cwd: '/work/docs' }, { uuid: 'home', cwd: '/home/me' }];
  const owner = (cwd) => ownerByFolder(cwd, sessions, '/home/me');
  assert.deepEqual(['/work/app/src', '/work/app/.claude/worktrees/fix/web', '/work/docs', '/work/application', '/home/me/other', '/'].map(owner), ['root', 'tree', 'shared:/work/docs', '', '', '']);
});

test('CPU is the time used since the last reading', () => {
  const before = parseProcesses(row(5, 1, 0, 1, '0:10.00', 'node'));
  const now = (pid, time) => parseProcesses(row(pid, 1, 7, 1, time, 'node')).get(pid);
  assert.equal(cpuPercent(now(5, '0:14.00'), before, 4), 100);
  assert.equal(cpuPercent(now(6, '0:02.00'), before, 4), 50);
  assert.equal(cpuPercent(now(5, '0:14.00'), null, 4), 7);
});

const numbersOf = (line) => line.replace(/^((?:\S+ ){6})(\S+).*$/, (_, numbers, program) => numbers + program.split('/').pop());
const commandsOf = (lines) => new Map(lines.map((line) => [Number(line.split(' ')[0]), line.split(' ').slice(6).join(' ')]));

function machine(steps, folders = {}, usage = new Array(), overrides = {}) {
  let step = -1, count = -1, now = 1000;
  const asked = { commands: new Array(), folders: new Array(), usage: new Array() };
  const current = () => steps[Math.min(step, steps.length - 1)];
  const read = loadReader({
    clock: () => now,
    user: ME,
    self: 900,
    hasUsage: usage.length > 0,
    machine: { cores: 10, memory: 20 * GB },
    readProcesses: async () => { step++; return current().map(numbersOf).join('\n'); },
    readCommands: async (pids) => { asked.commands.push(pids); const all = commandsOf(current()); return new Map(pids.map((p) => [p, all.get(p) ?? ''])); },
    readFolders: async (pids) => { asked.folders.push(pids); return new Map(pids.filter((p) => folders[p]).map((p) => [p, folders[p]])); },
    readUsage: async (pids) => { asked.usage.push(pids); return new Map(Object.entries(usage[Math.min(++count, usage.length - 1)] ?? {}).map(([p, counts]) => [Number(p), counts])); },
    readStarters: async (pids) => new Map(pids.map((p) => [p, { uuid: '', local: '' }])),
    ...overrides,
  });
  const next = async (sessions, wait = 4000, hosts = new Map()) => {
    now += wait;
    const reading = await read(sessions, hosts);
    await new Promise((resolve) => setImmediate(resolve));
    return reading;
  };
  return { asked, next };
}

test('a reading adds up each tree, follows orphans and skips the dashboard itself', async () => {
  const sessions = [{ uuid: 'one', pid: 10, cwd: '/work/app' }, { uuid: 'two', pid: 20, cwd: '/work/docs' }, { uuid: 'three', pid: 30, cwd: '/work/docs' }];
  const base = [row(10, 1, 1, 100, '0:10.00', 'claude'), row(20, 1, 0, 100, '0:10.00', 'claude'), row(30, 1, 0, 100, '0:10.00', 'claude'), row(900, 11, 50, 900, '9:00.00', 'node scan.mjs'), row(901, 900, 50, 900, '9:00.00', 'ps'), row(60, 1, 0, 50, '0:01.00', 'node watcher.mjs'), row(70, 1, 0, 50, '0:01.00', 'node other.mjs'), row(80, 1, 0, 50, '0:01.00', '/System/Library/thing')];
  const m = machine([
    [...base, row(11, 10, 0, 10, '0:01.00', '/bin/zsh -c x'), row(12, 11, 0, 200, '0:01.00', 'npm run dev'), row(13, 12, 0, 200, '0:01.00', 'node child.mjs')],
    [...base, row(12, 1, 0, 200, '0:03.00', 'npm run dev'), row(13, 12, 0, 200, '0:03.00', 'node child.mjs')],
  ], { 60: '/work/docs/site', 70: '/elsewhere' });
  await m.next(sessions);
  const { groups } = await m.next(sessions);
  assert.deepEqual([groups.get('one')?.processes, groups.get('one')?.cpu, groups.get('one')?.kinds], [3, 100, ['dev']]);
  assert.equal(groups.get('two')?.processes, 1);
  assert.equal(groups.get('shared:/work/docs')?.processes, 1);
  assert.equal([...groups.values()].reduce((n, g) => n + g.processes, 0), 6);
  assert.deepEqual(m.asked.folders, [[60, 70]]);
});

test('a process on its own counts for the session that started it, wherever it runs', async () => {
  const sessions = [{ uuid: 'one', local: 'local_1', pid: 10, cwd: '/work/app' }, { uuid: 'two', local: 'local_2', pid: 20, cwd: '/work/docs' }];
  const all = [row(10, 1, 0, 100, '0:01.00', 'claude'), row(20, 1, 0, 100, '0:01.00', 'claude'), row(60, 1, 0, 50, '0:01.00', '/Applications/Browser.app/browser --headless'), row(61, 60, 0, 50, '0:01.00', '/Applications/Browser.app/helper'), row(70, 1, 0, 50, '0:01.00', 'node server.mjs'), row(80, 1, 0, 50, '0:01.00', 'node old.mjs'), row(90, 1, 0, 50, '0:01.00', '/Applications/Everyday.app/browser')];
  const starters = new Map([[60, { uuid: 'before-restart', local: 'local_1' }], [70, { uuid: 'one', local: '' }], [80, { uuid: 'three', local: 'local_3' }], [90, { uuid: 'one', local: 'local_1' }]]);
  const m = machine([all], { 60: '/elsewhere', 70: '/work/docs', 80: '/work/docs' }, [], { readStarters: async (pids) => new Map(pids.map((p) => [p, starters.get(p) ?? { uuid: '', local: '' }])) });
  await m.next(sessions);
  const { groups } = await m.next(sessions);
  assert.deepEqual(['one', 'two', 'local_3'].map((owner) => groups.get(owner)?.processes), [4, 1, 1]);
  assert.equal(groups.size, 3);
});

test('processes of one closed session share a row, also when some carry only one of its ids', async () => {
  const all = [row(60, 1, 0, 50, '0:01.00', 'node server.mjs'), row(70, 1, 0, 50, '0:01.00', 'node watcher.mjs')];
  const starters = new Map([[60, { uuid: 'three', local: 'local_3' }], [70, { uuid: 'three', local: '' }]]);
  const m = machine([all], {}, [], { readStarters: async () => starters });
  const hosts = new Map([['three', 'local_3']]);
  await m.next([], 4000, hosts);
  const { groups } = await m.next([], 4000, hosts);
  assert.deepEqual([...groups].map(([owner, found]) => [owner, found.processes]), [['local_3', 2]]);
});

test('the session that started a process is read from its environment', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', env: { NOTE: 'one\ntwo', CLAUDE_CODE_SESSION_ID: 'uuid-7', CLAUDE_CODE_HOST_SESSION_ID: 'local_7' } });
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', env: {} });
  try {
    await new Promise((resolve) => setTimeout(resolve, 300));
    const found = await readStarters([child.pid ?? 0, other.pid ?? 0]);
    assert.deepEqual([found.get(child.pid ?? 0), found.get(other.pid ?? 0)], [{ uuid: 'uuid-7', local: 'local_7', keep: false }, { uuid: '', local: '', keep: false }]);
  } finally {
    child.kill();
    other.kill();
  }
});

test('a command line is read once, and again when the process turns into another program', async () => {
  const sessions = [{ uuid: 'one', pid: 10, cwd: '/work/app' }];
  const m = machine([
    [row(10, 1, 0, 1, '0:01.00', 'claude'), row(11, 10, 0, 1, '0:00.10', '/bin/zsh -c npm test')],
    [row(10, 1, 0, 1, '0:01.00', 'claude'), row(11, 10, 0, 1, '0:00.10', '/bin/zsh -c npm test')],
    [row(10, 1, 0, 1, '0:01.00', 'claude'), row(11, 10, 0, 1, '0:00.20', 'npm test')],
    [row(10, 1, 0, 1, '0:01.00', 'claude'), row(11, 10, 0, 1, '0:00.05', 'npm run dev')],
  ]);
  const kinds = [];
  for (let i = 0; i < 4; i++) kinds.push((await m.next(sessions)).groups.get('one')?.kinds.join());
  assert.deepEqual(kinds, ['', '', 'tests', 'dev']);
  assert.deepEqual(m.asked.commands, [[10, 11], [11], [11]]);
});

test('a slow folder lookup never holds a reading up', async () => {
  const sessions = [{ uuid: 'one', pid: 10, cwd: '/work/app' }];
  const release = new Array();
  const m = machine([[row(10, 1, 0, 1, '0:01.00', 'claude'), row(60, 1, 0, 50, '0:01.00', 'node watcher.mjs')]], {}, new Array(), { readFolders: () => new Promise((resolve) => release.push(resolve)) });
  await m.next(sessions);
  const waiting = await m.next(sessions);
  assert.deepEqual([waiting.ready, waiting.groups.get('one')?.processes, release.length], [false, 1, 1]);
  release[0](new Map([[60, '/work/app']]));
  await new Promise((resolve) => setImmediate(resolve));
  const found = await m.next(sessions);
  await m.next(sessions);
  assert.deepEqual([found.ready, found.groups.get('one')?.processes, release.length], [true, 2, 1]);
});

test('disk speed comes from two counts, and idle processes are counted less often', async () => {
  const sessions = [{ uuid: 'one', pid: 10, cwd: '/work/app' }];
  const at = (time) => [row(10, 1, 5, 100, time, 'claude'), row(11, 10, 0, 10, '0:01.00', 'sleep 100')];
  const counts = (disk) => ({ 10: { memory: 300 * MB, disk }, 11: { memory: 2 * GB, disk: 0 } });
  const m = machine([at('0:01.00'), at('0:02.00'), at('0:03.00'), at('0:04.00')], {}, [counts(1000), counts(9000), counts(9000)]);
  const first = await m.next(sessions);
  assert.deepEqual([first.disk, first.ready, first.groups.get('one')?.memory], [false, false, 110 * MB]);
  await m.next(sessions);
  const third = await m.next(sessions);
  assert.deepEqual([third.disk, third.ready], [true, true]);
  assert.equal(third.groups.get('one')?.disk, 2000);
  assert.deepEqual(m.asked.usage, [[10, 11], [10], [10]]);
  await m.next(sessions, 30000);
  assert.deepEqual(m.asked.usage[3], [10, 11]);
});

test('the disk speed of an idle process is spread over the time since its own last count', async () => {
  const sessions = [{ uuid: 'one', pid: 10, cwd: '/work/app' }];
  const idle = [row(10, 1, 0, 100, '0:01.00', 'claude'), row(11, 10, 0, 10, '0:01.00', 'node server.mjs')];
  const at = (disk) => ({ 11: { memory: 10 * MB, disk } });
  const m = machine([idle], {}, [at(0), ...new Array(7).fill({}), at(32000)]);
  for (let i = 0; i < 9; i++) await m.next(sessions);
  assert.equal((await m.next(sessions)).groups.get('one')?.disk, 1000);
});

test('memory that was swapped out still counts, and can make a session heavy', async () => {
  const sessions = [{ uuid: 'one', pid: 10, cwd: '/work/app' }];
  const at = (time) => [row(10, 1, 0, 100, time, 'claude'), row(11, 10, 0, 5, '0:01.00', 'node server.mjs')];
  const m = machine([at('0:01.00'), at('0:01.00'), at('0:01.00')], {}, [{ 10: { memory: 200 * MB, disk: 0 }, 11: { memory: 3 * GB, disk: 0 } }]);
  const heavy = [];
  for (let i = 0; i < 3; i++) heavy.push((await m.next(sessions)).groups.get('one'));
  assert.equal(heavy[2]?.memory, 3 * GB + 200 * MB);
  assert.deepEqual(heavy.map((g) => g?.heavy), [false, true, true]);
});

test('readings are shared, and a session stays heavy until it clearly is not', async () => {
  const sessions = [{ uuid: 'one', pid: 10, cwd: '/work/app' }];
  const at = (time) => [row(10, 1, 0, 1, time, 'claude')];
  const m = machine([[row(10, 1, 100, 1, '0:01.00', 'claude')], at('0:03.40'), at('0:05.80'), at('0:05.80'), at('0:05.80')]);
  const first = await m.next(sessions);
  assert.equal(await m.next(sessions, 500), first);
  const heavy = [first.groups.get('one')?.heavy];
  for (let i = 0; i < 4; i++) heavy.push((await m.next(sessions)).groups.get('one')?.heavy);
  assert.deepEqual(heavy, [true, true, true, false, false]);
});

const group = (cpu, gigabytes, extra = {}) => ({ cpu, memory: gigabytes * GB, disk: 0, processes: 2, kinds: new Array(), program: '', weight: cpu / 1000 + gigabytes / 20, heavy: cpu > 100, ...extra });
const liveSession = (uuid, cwd, status = 'idle') => ({ uuid, pid: 1, local: 'local_' + uuid, name: '', cwd, status, waitingFor: '', since: 0, link: '' });
const record = (uuid, title) => ({ local: 'local_' + uuid, cli: uuid, title });
const liveMap = (list) => new Map(list.map((s) => [s.uuid, s]));
const desktopMap = (list) => new Map(list.map((s) => [s.local, s]));

function view(patch = {}, extra = {}) {
  return loadView({
    reading: { at: 5, ready: true, disk: true, machine: { cores: 10, memory: 20 * GB }, groups: new Map([['quiet', group(1, 0.1)], ['tests', group(420, 2, { kinds: ['tests', 'dev'], disk: 3 * 1024 * 1024 })], ['script', group(80, 0.5, { program: 'python3' })], ['shared:/work/docs', group(5, 0.2)]]) },
    live: liveMap([liveSession('quiet', '/work/docs', 'busy'), liveSession('tests', '/work/app'), liveSession('script', '/work/docs')]),
    desktop: desktopMap([record('quiet', 'Write the guide'), record('tests', 'Fix the "login" test'), record('script', 'Import data')]),
    seats: new Map([['tests', { id: 'a1', name: 'Fern', room: roomId('/work/app'), label: 'app' }]]),
    settings: { ...settings, ...patch },
    anonymize: false,
    ...extra,
  });
}

test('the heaviest session comes first, with what it is doing', () => {
  const seen = view();
  assert.deepEqual(seen.sessions.map((s) => [s.name, s.project, s.doing.join(', '), s.heavy]), [
    ['Fix the "login" test', 'app', 'Running tests, Dev server', true],
    ['Import data', 'docs', 'Running python3', false],
    ['Shared by 2 sessions', 'docs', 'Background processes', false],
    ['Write the guide', 'docs', 'Thinking', false],
  ]);
  assert.equal(seen.total.cpu, 506);
  assert.match(loadText(seen, 1), /^RUNNING: 4\nSHOWN: 1\nTOTAL: CPU 5\.1 of 10 cores \| memory 2\.8 GB of 20\.0 GB \| disk 3\.0 MB\/s\nROW: 1 \| "Fix the \\"login\\" test" \| "app" \| CPU 420% \| 2\.0 GB \| disk 3\.0 MB\/s \| Running tests, Dev server \| HEAVY$/);
});

test('a row tells work on this computer from work on a Mergestorm machine', () => {
  const doing = (kinds) => view({}, { reading: { at: 5, ready: true, disk: true, machine: { cores: 10, memory: 20 * GB }, groups: new Map([['u1', group(90, 1, { kinds })]]) } }).sessions[0].doing;
  assert.deepEqual(doing(['remote']), ['On a Mergestorm machine']);
  assert.deepEqual(doing(['tests']), ['Running tests']);
  assert.deepEqual(doing(['tests', 'remote', 'dev']), ['Running tests here', 'Dev server here', 'Also on a Mergestorm machine']);
});

test('what a closed session left behind keeps its title and says so, and an unknown session is not called closed', () => {
  const reading = { at: 5, ready: true, disk: true, machine: { cores: 10, memory: 20 * GB }, groups: new Map([['local_gone', group(90, 1, { kinds: ['browser'] })], ['lost', group(1, 0.1)]]) };
  const desktop = desktopMap([{ ...record('gone', 'Try the new menu'), cwd: '/work/app' }]);
  const rows = (patch) => view(patch, { reading, desktop, seats: new Map() }).sessions.map((s) => [s.name, s.project, s.doing.join(', ')]);
  assert.deepEqual(rows({}), [['Try the new menu', 'app', 'Left over, Driving a browser'], ['Session', '', 'Background processes']]);
  assert.deepEqual(rows({ streamer: true }), [['app', '', 'Name hidden'], ['Session', '', 'Name hidden']]);
});

test('what a session left behind can be stopped once the session is over or after an hour', () => {
  const groups = new Map([['local_gone', group(90, 1, { kinds: ['browser'] })], ['u1', group(5, 1)]]);
  const reading = { at: 5, ready: true, disk: true, machine: { cores: 10, memory: 20 * GB }, groups };
  const piece = (owner, minutes, extra) => ({ id: owner + minutes, owner, title: '', cli: '', running: false, archived: false, kinds: ['browser'], program: 'node', age: minutes * 60000, processes: [], ...extra });
  const rows = (leftovers, patch, more) => view(patch, { reading, live: liveMap([liveSession('u1', '/work/app', 'busy')]), desktop: desktopMap([{ ...record('gone', 'Try the new menu'), cwd: '/work/app', ...more }]), seats: new Map(), leftovers }).sessions.map((s) => [s.doing.join(', '), s.left?.text ?? '']);
  assert.deepEqual(rows([piece('local_gone', 5)]), [['Closed', 'test browser, 5 min'], ['Thinking', '']]);
  assert.deepEqual(rows([piece('local_gone', 5)], {}, { archived: true })[0][0], 'Archived');
  assert.deepEqual(rows([piece('u1', 59, { running: true })])[1], ['Thinking', '']);
  assert.deepEqual(rows([piece('u1', 59, { running: true }), piece('u1', 200, { running: true, kinds: ['dev', 'browser'] }), piece('u1', 4000, { running: true, kinds: [], program: 'java' })])[1], ['Thinking', 'dev server, test browser, java, 3 days']);
  assert.deepEqual(rows([piece('local_gone', 5), piece('u1', 200, { running: true })], { streamer: true }).map((r) => r[1]), ['', '']);
  const text = loadText(view({}, { reading, desktop: desktopMap([record('gone', 'Try')]), seats: new Map(), leftovers: [piece('local_gone', 130)] }), 1);
  assert.match(text, /\| Closed, left over: test browser, 2 h \|/);
});

test('a session still marked heavy stays above one that is not', () => {
  const reading = { at: 5, ready: true, disk: true, machine: { cores: 10, memory: 20 * GB }, groups: new Map([['quiet', group(60, 0, { weight: 0.065 })], ['tests', group(50, 0, { weight: 0.055, heavy: true })]]) };
  assert.deepEqual(view({}, { reading }).sessions.map((s) => s.heavy), [true, false]);
});

test('streamer mode shows sessions of ticked sidebars and only the sidebar name of all others', () => {
  const seen = view({ streamer: true, onAir: [roomId('/work/app')] });
  assert.deepEqual(seen.sessions.map((s) => [s.name, s.project, s.doing.join(', '), s.offAir]), [
    ['Fix the "login" test', 'app', 'Running tests, Dev server', false],
    ['docs', '', 'Name hidden', true],
    ['docs', '', 'Name hidden', true],
    ['docs', '', 'Name hidden', true],
  ]);
  const text = JSON.stringify(seen) + loadText(seen, 10);
  for (const secret of ['Import', 'guide', 'python3', 'Shared', 'Thinking', '/work']) assert.ok(!text.includes(secret), secret);
});

test('a session filed into a sidebar section goes by that section, not by the folder it was started in', () => {
  const sections = new Map([['local_tests', 'Desktop app']]);
  assert.deepEqual(view({}, { sections }).sessions.slice(0, 2).map((s) => [s.name, s.project]), [['Fix the "login" test', 'Desktop app'], ['Import data', 'docs']]);
  assert.deepEqual(view({ streamer: true }, { sections }).sessions.slice(0, 2).map((s) => [s.name, s.project]), [['Desktop app', ''], ['docs', '']]);
  assert.ok(!JSON.stringify(view({}, { sections, anonymize: true })).includes('Desktop app'));
});

test('sections are read for the account in use, and a broken settings file keeps the last ones', () => {
  const root = mkdtempSync(join(tmpdir(), 'so-sections-'));
  const file = join(root, 'config.json');
  const save = (scopes) => writeFileSync(file, JSON.stringify({ preferences: { epitaxyPrefs: { 'dframe-group-scopes': scopes } } }));
  const session = (account, last) => {
    mkdirSync(join(root, 'sessions', account, 'org'), { recursive: true });
    for (const id of ['local_one', 'local_two', 'local_three']) writeFileSync(join(root, 'sessions', account, 'org', id + '.json'), JSON.stringify({ sessionId: id, cliSessionId: id + '-cli', cwd: '/work/app', title: id, lastActivityAt: last }));
  };
  try {
    session('old', 1);
    session('new', 2);
    save({
      'old/org': { groups: [{ id: 'g1', name: 'Before' }], assignments: { 'code:local_one': 'g1', 'code:local_two': 'g1' } },
      'new/org': { groups: [{ id: 'g2', name: ' Desktop app ' }], assignments: { 'code:local_one': 'g2', 'code:local_three': 'deleted' } },
    });
    const desktop = desktopSessions(join(root, 'sessions'));
    assert.deepEqual([...sidebarSections(desktop, file)], [['local_one', 'Desktop app']]);
    writeFileSync(file, '{');
    assert.deepEqual([...sidebarSections(desktop, file)], [['local_one', 'Desktop app']]);
    assert.equal(sidebarSections(desktop, join(root, 'missing.json')).size, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('in streamer mode a sidebar nobody ticked is hidden', () => {
  assert.deepEqual(view({ streamer: true }).sessions.map((s) => s.name), ['app', 'docs', 'docs', 'docs']);
});

test('anonymized rooms keep titles and folders out', () => {
  const text = JSON.stringify(view({ anonymize: true }, { anonymize: true, seats: new Map([['tests', { id: 'a1', name: 'Fern', room: 'r1', label: 'Room A' }]]) }));
  for (const secret of ['docs', 'Import', 'guide', 'login', '/work']) assert.ok(!text.includes(secret), secret);
  assert.ok(text.includes('Room A'));
});
