import { test } from 'node:test';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { closingStatus, liveSessions } from '../lib/live.mjs';
import { contextWindow } from '../lib/context.mjs';
import { isDropped, markSeen, pickNext, readSeen } from '../lib/seen.mjs';
import { roster } from '../lib/roster.mjs';
import { desktopSessions, openRecords, roomLabel, roomRoot } from '../lib/sessions.mjs';

const scratch = () => mkdtempSync(join(tmpdir(), 'so-roster-'));
const settings = { order: ['atlas', 'beacon'], onAir: new Array(), streamer: false };

function liveDir(records) {
  const dir = scratch();
  records.forEach((r, n) => writeFileSync(join(dir, `${100 + n}.json`), JSON.stringify({ pid: 100 + n, sessionId: 'uuid-' + n, hostSessionId: 'local_' + n, name: 'Session ' + n, cwd: '/work/atlas', status: 'idle', statusUpdatedAt: 5000, ...r })));
  writeFileSync(join(dir, '1.2.key'), 'x');
  writeFileSync(join(dir, '9.json'), '{broken');
  return dir;
}

function transcripts(replies) {
  const projects = scratch();
  replies.forEach(({ cwd = '/work/atlas', text, at = '2026-10-06T12:00:00.000Z' }, n) => {
    const dir = join(projects, cwd.replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(dir, { recursive: true });
    const lines = [{ type: 'user', message: { role: 'user', content: 'go' } }, { type: 'assistant', timestamp: at, message: { content: [{ type: 'text', text }] } }];
    writeFileSync(join(dir, `uuid-${n}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  });
  return projects;
}

const desktopOf = (records) => Object.assign(new Map(records.map((r, n) => ['local_' + n, { local: 'local_' + n, cli: 'uuid-' + n, title: 'Title ' + n, mode: 'auto', archived: false, ...r }])), { available: true });

test('closingStatus reads the last line in its usual forms', () => {
  assert.deepEqual(closingStatus('Pick one.\n\nSTATUS: needs-you \u2014 blue or green?'), { state: 'needs-you', line: 'blue or green?', body: 'Pick one.' });
  assert.deepEqual(closingStatus('`STATUS: done - landed in main`\n'), { state: 'done', line: 'landed in main', body: '' });
  assert.deepEqual(closingStatus('**STATUS:** waiting: CI'), { state: 'waiting', line: 'CI', body: '' });
  assert.equal(closingStatus('STATUS: done \u2014 early\nand more text'), null);
  assert.equal(closingStatus(''), null);
});

test('liveSessions keeps running interactive sessions only', () => {
  const dir = liveDir([{}, { entrypoint: 'sdk-cli' }, {}, { bridgeSessionId: 'session_abc123', status: 'busy' }, { bridgeSessionId: 'https://evil.example', status: 'unheard-of' }]);
  const live = liveSessions(dir, (pid) => pid !== 102);
  assert.deepEqual([...live.keys()], ['uuid-0', 'uuid-3', 'uuid-4']);
  assert.equal(live.get('uuid-3').link, 'https://claude.ai/code/session_abc123');
  assert.equal(live.get('uuid-4').link, '');
  assert.equal(live.get('uuid-4').status, '');
  assert.equal(liveSessions(join(dir, 'missing')).size, 0);
});

test('contextWindow follows the auto-compact window', () => {
  assert.equal(contextWindow('claude-opus-5-6', {}), 400000);
  assert.equal(contextWindow('claude-haiku-5-5-20261001', {}), 400000);
  assert.equal(contextWindow('claude-opus-5-6', { autoCompactWindow: '1M' }), 1000000);
  assert.equal(contextWindow('claude-opus-5-6', { autoCompactWindow: 200000, modelSettings: { 'claude-opus-5-6': { autoCompactWindow: '600k' } } }), 600000);
  assert.equal(contextWindow('claude-opus-5-6', { modelSettings: { 'claude-opus-5-6': { autoCompactWindow: 'auto' } } }), 400000);
  assert.equal(contextWindow('claude-sonnet-4-5[1m]', {}), 1000000);
  assert.equal(contextWindow('someone-elses-model', {}), 0);
});

test('roster names what each session needs, by floor priority and then oldest first', () => {
  const live = liveSessions(liveDir([
    { cwd: '/work/beacon' }, { status: 'busy' }, {}, { status: 'waiting', waitingFor: 'permission prompt' }, { cwd: '/work/zeta' }, {},
  ]), () => true);
  const projects = transcripts([
    { cwd: '/work/beacon', text: 'Ready.\nSTATUS: needs-you \u2014 ship it?' }, { text: 'STATUS: needs-you \u2014 old question' }, { text: 'All good.\nSTATUS: done \u2014 merged' },
    { text: 'Running it' }, { cwd: '/work/zeta', text: 'STATUS: needs-you \u2014 later?' }, { text: 'A or B?\nSTATUS: needs-you \u2014 A or B?' },
  ]);
  const all = roster({ settings, live, projects, desktop: desktopOf([{}, {}, {}, {}, {}, { mode: 'bypassPermissions' }]) });
  assert.deepEqual(all.filter((s) => s.needsYou).map((s) => [s.title, s.line]), [['Title 3', 'permission prompt'], ['Title 5', 'A or B?'], ['Title 0', 'ship it?'], ['Title 4', 'later?']]);
  assert.deepEqual(all.map((s) => [s.uuid, s.state]).sort(), [['uuid-0', 'needs-you'], ['uuid-1', 'working'], ['uuid-2', 'done'], ['uuid-3', 'approval'], ['uuid-4', 'needs-you'], ['uuid-5', 'needs-you']]);
  assert.equal(all.find((s) => s.uuid === 'uuid-0').body, 'Ready.');
  assert.equal(all.find((s) => s.uuid === 'uuid-5').mode, 'bypassPermissions');
});

test('roster finds the desktop record of a session that moved to a new transcript', () => {
  const live = liveSessions(liveDir([{ sessionId: 'uuid-new' }]), () => true);
  const all = roster({ settings, live, projects: scratch(), desktop: desktopOf([{ mode: 'bypassPermissions' }]) });
  assert.deepEqual(all.map((s) => [s.title, s.mode]), [['Title 0', 'bypassPermissions']]);
});

test('open sessions that are not running stay on the list, and say so', () => {
  const live = liveSessions(liveDir([{}]), () => true);
  const projects = transcripts([
    { text: 'STATUS: needs-you \u2014 first?' }, { text: 'Two ways.\nSTATUS: needs-you \u2014 A or B?' }, { text: 'STATUS: waiting \u2014 CI' }, { text: 'STATUS: done \u2014 merged' }, { text: 'Just talking' },
    { text: 'STATUS: needs-you \u2014 scheduled?' }, { text: 'STATUS: needs-you \u2014 archived?' }, { text: 'STATUS: needs-you \u2014 old account?' }, { text: 'STATUS: needs-you \u2014 no folder?' },
  ]);
  const rec = { account: 'now', last: 10, cwd: '/work/atlas' };
  const desktop = desktopOf([rec, rec, rec, rec, rec, { ...rec, routine: true }, { ...rec, archived: true }, { ...rec, account: 'before', last: 5 }, { ...rec, cwd: '' }]);
  const all = roster({ settings, live, projects, desktop }).sort((a, b) => a.uuid.localeCompare(b.uuid));
  assert.deepEqual(all.map((s) => [s.title, s.state, s.needsYou, s.stopped]), [
    ['Title 0', 'needs-you', true, false], ['Title 1', 'needs-you', true, true], ['Title 2', 'stopped', false, true], ['Title 3', 'done', false, true], ['Title 4', 'idle', false, true], ['Title 8', 'needs-you', true, true],
  ]);
  assert.deepEqual([all[1].line, all[1].body, all[1].name, all[1].link], ['A or B?', 'Two ways.', '', '']);
});

test('a running session that moved to a new transcript is listed once', () => {
  const live = liveSessions(liveDir([{ sessionId: 'uuid-new' }]), () => true);
  const all = roster({ settings, live, projects: scratch(), desktop: desktopOf([{ account: 'now', last: 10, cwd: '/work/atlas' }]) });
  assert.deepEqual(all.map((s) => [s.uuid, s.stopped]), [['uuid-new', false]]);
});

test('the account in use decides when two accounts hold the same session', () => {
  for (const [current, before] of [['a', 'z'], ['z', 'a']]) {
    const root = scratch();
    const write = (account, id, fields) => {
      const dir = join(root, account, 'org');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, id + '.json'), JSON.stringify({ sessionId: id, cliSessionId: 'uuid-' + id, cwd: '/work/atlas', lastActivityAt: 5, title: account, ...fields }));
    };
    write(before, 'local_1', {});
    write(before, 'local_2', { isArchived: true });
    write(before, 'local_3', {});
    write(current, 'local_1', { isArchived: true });
    write(current, 'local_2', {});
    write(current, 'local_4', { lastActivityAt: 9 });
    const desktop = desktopSessions(root);
    assert.equal(desktop.available, true);
    assert.deepEqual(openRecords(desktop).map((r) => [r.local, r.title, r.cwd]).sort(), [['local_2', current, '/work/atlas'], ['local_4', current, '/work/atlas']]);
  }
  assert.equal(desktopSessions(join(scratch(), 'missing')).size, 0);
});

test('roster looks further back when the last reply is far from the end', () => {
  const projects = transcripts([{ text: 'Far back.\nSTATUS: needs-you \u2014 still there?' }]);
  const file = join(projects, '-work-atlas', 'uuid-0.jsonl');
  appendFileSync(file, (JSON.stringify({ type: 'progress', data: 'x'.repeat(1000) }) + '\n').repeat(100));
  const all = roster({ settings, live: liveSessions(liveDir([{}]), () => true), projects, desktop: desktopOf([{}]) });
  assert.deepEqual(all.map((s) => [s.state, s.line]), [['needs-you', 'still there?']]);
});

test('roster leaves archived sessions out and marks off-air ones', () => {
  const live = liveSessions(liveDir([{}, {}]), () => true);
  const all = roster({ settings: { ...settings, streamer: true }, live, projects: scratch(), desktop: desktopOf([{ archived: true }, {}]) });
  assert.deepEqual(all.map((s) => [s.uuid, s.offAir, s.state]), [['uuid-1', true, 'idle']]);
});

test('pickNext goes round, and a drop lasts until the session says something new', () => {
  const file = join(scratch(), 'state', 'seen.json');
  const a = { uuid: 'a', since: 1 }, b = { uuid: 'b', since: 1 };
  const next = () => pickNext([a, b], readSeen(file))?.uuid;
  assert.equal(next(), 'a');
  markSeen(a, { file, now: 1000 });
  assert.equal(next(), 'b');
  markSeen(b, { file, now: 2000 });
  assert.equal(next(), 'a');
  markSeen(a, { file, now: 3000, dropped: true });
  markSeen(b, { file, now: 4000, dropped: true });
  assert.equal(next(), undefined);
  assert.equal(isDropped(a, readSeen(file)), true);
  a.since = 2;
  assert.equal(next(), 'a');
});

test('a drop outlives the weeks, and the marks on disk stay bounded', () => {
  const file = join(scratch(), 'seen.json');
  const old = { uuid: 'old', since: 1 };
  markSeen(old, { file, now: 1000, dropped: true });
  markSeen({ uuid: 'later', since: 1 }, { file, now: 1000 + 60 * 24 * 3600 * 1000 });
  assert.equal(isDropped(old, readSeen(file)), true);
  writeFileSync(file, JSON.stringify({ items: Array.from({ length: 900 }, (_, n) => ({ sessionId: 's' + n, since: 1, shownAt: n, dropped: true })) }));
  markSeen({ uuid: 'new', since: 1 }, { file, now: 5000 });
  const kept = readSeen(file);
  assert.equal(kept.size, 501);
  assert.ok(kept.has('new') && kept.has('s899') && !kept.has('s0'));
  writeFileSync(file, JSON.stringify({ items: Array.from({ length: 900 }, (_, n) => ({ sessionId: n ? 's' + n : 'old', since: 1, shownAt: n, dropped: n === 0 })) }));
  markSeen({ uuid: 'new', since: 1 }, { file, now: 5000 });
  assert.equal(readSeen(file).size, 501);
  assert.equal(isDropped(old, readSeen(file)), true);
});

test('programs marking sessions at the same moment keep each other\'s marks', async () => {
  const file = join(scratch(), 'seen.json');
  const code = `import { markSeen } from ${JSON.stringify(new URL('../lib/seen.mjs', import.meta.url).href)};
const [, file, who] = process.argv;
for (let n = 0; n < 40; n++) markSeen({ uuid: who + n, since: 1 }, { file, dropped: true });`;
  await Promise.all(['a', 'b', 'c', 'd', 'e'].map((who) => promisify(execFile)(process.execPath, ['--input-type=module', '-e', code, file, who])));
  assert.equal(readSeen(file).size, 200);
});

test('a lock left behind by a crash does not block the next write', () => {
  const file = join(scratch(), 'seen.json');
  mkdirSync(file + '.lock');
  markSeen({ uuid: 'a', since: 1 }, { file });
  const start = Date.now();
  markSeen({ uuid: 'b', since: 1 }, { file });
  assert.ok(Date.now() - start < 500);
  assert.equal(readSeen(file).size, 2);
});

test('sessions without a folder share one floor', () => {
  const root = roomRoot('/apps/Claude/scratch-workspaces/one/two/scratch-x');
  assert.equal(root, roomRoot('/apps/Claude/scratch-workspaces/three'));
  assert.equal(roomLabel(root), 'No folder');
});

test('every project with an open session has a floor, also above the agent cap', () => {
  const home = scratch();
  const desktop = join(home, 'Library', 'Application Support', 'Claude', 'claude-code-sessions', 'account', 'org');
  mkdirSync(desktop, { recursive: true });
  const projects = Array.from({ length: 15 }, (_, n) => 'project-' + String(n).padStart(2, '0'));
  const add = (id, name, minutes, folderSaid = true) => {
    const cwd = '/work/' + name, dir = join(home, '.claude', 'projects', '-work-' + name), file = join(dir, `uuid-${id}.jsonl`), at = new Date(Date.now() - minutes * 60000);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(desktop, `local_${id}.json`), JSON.stringify({ sessionId: 'local_' + id, cliSessionId: 'uuid-' + id, cwd, title: id, lastActivityAt: at.getTime() }));
    writeFileSync(file, JSON.stringify({ type: 'user', ...(folderSaid ? { cwd } : {}), timestamp: at.toISOString(), message: { role: 'user', content: 'go' } }) + '\n');
    utimesSync(file, at, at);
  };
  for (let n = 0; n < 10; n++) add('busy-' + n, projects[0], 10 + n);
  projects.slice(1).forEach((name, n) => add(name, name, 60 + n));
  add('no-folder-yet', projects[14], 1, false);
  const scan = (...args) => JSON.parse(execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), '..', 'scan.mjs'), '--once', '--json', '--show-titles', ...args], { env: { ...process.env, HOME: home }, encoding: 'utf8' }));
  const all = scan(), capped = scan('--max', '18'), tight = scan('--max', '10');
  assert.deepEqual(all.rooms.map((r) => r.label), projects);
  assert.equal(all.agents.length, 24);
  assert.deepEqual(capped.rooms.map((r) => r.label), projects);
  assert.deepEqual(capped.agents.map((a) => a.title), ['busy-0', 'busy-1', 'busy-2', 'busy-3', ...projects.slice(1)]);
  assert.deepEqual(tight.rooms.map((r) => r.label), projects);
  assert.deepEqual(tight.agents.map((a) => a.title), ['busy-0', ...projects.slice(1)]);
  const queued = Array.from({ length: 24 }, (_, n) => 'queued-' + n);
  queued.forEach((id, n) => add(id, projects[0], 200 + n));
  mkdirSync(join(home, '.session-orchestrator'), { recursive: true });
  writeFileSync(join(home, '.session-orchestrator', 'queue.json'), JSON.stringify({ at: new Date().toISOString(), items: queued.map((id) => ({ sessionId: 'local_' + id })) }));
  const full = scan();
  assert.equal(full.queueSize, 24);
  assert.deepEqual(full.agents.map((a) => a.title), ['busy-0', ...projects.slice(1), ...queued.slice(0, 23)]);
});

test('the scanner takes state and queue from the live sessions', () => {
  const home = scratch();
  const desktop = join(home, 'Library', 'Application Support', 'Claude', 'claude-code-sessions', 'account', 'org');
  const live = join(home, '.claude', 'sessions'), project = join(home, '.claude', 'projects', '-work-atlas');
  for (const dir of [desktop, live, project]) mkdirSync(dir, { recursive: true });
  const at = new Date(Date.now() - 3600000).toISOString();
  const add = (n, status, text, running = true) => {
    const uuid = 'uuid-' + n, local = 'local_' + n;
    writeFileSync(join(desktop, local + '.json'), JSON.stringify({ sessionId: local, cliSessionId: uuid, cwd: '/work/atlas', title: 'Title ' + n, permissionMode: 'auto', lastActivityAt: n }));
    writeFileSync(join(project, uuid + '.jsonl'), [{ type: 'user', userType: 'external', cwd: '/work/atlas', timestamp: at, message: { role: 'user', content: 'go' } }, { type: 'assistant', cwd: '/work/atlas', timestamp: at, message: { content: [{ type: 'text', text }, ...(status === 'waiting' || status === 'cut' ? [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }] : [])] } }].map((l) => JSON.stringify(l)).join('\n') + '\n');
    utimesSync(join(project, uuid + '.jsonl'), new Date(at), new Date(at));
    if (running) writeFileSync(join(live, `${200 + n}.json`), JSON.stringify({ pid: process.pid, sessionId: uuid, hostSessionId: local, name: 'Title ' + n, cwd: '/work/atlas', status, waitingFor: status === 'waiting' ? 'permission prompt' : undefined, statusUpdatedAt: Date.now() - 1000 }));
  };
  add(1, 'busy', 'Still going');
  add(2, 'idle', 'STATUS: needs-you \u2014 blue or green?');
  add(3, 'waiting', 'Running it');
  add(4, 'idle', 'STATUS: done \u2014 merged');
  add(5, 'cut', 'Stopped halfway', false);
  add(6, 'idle', 'STATUS: needs-you \u2014 left or right?', false);
  const scan = (...args) => execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), '..', 'scan.mjs'), ...args], { env: { ...process.env, HOME: home }, encoding: 'utf8' });
  const snap = JSON.parse(scan('--once', '--json', '--show-titles'));
  const states = Object.fromEntries(snap.agents.map((a) => [a.title, a.approval ? 'approval' : a.state]));
  assert.deepEqual(states, { 'Title 1': 'working', 'Title 2': 'waiting', 'Title 3': 'approval', 'Title 4': 'idle', 'Title 5': 'idle', 'Title 6': 'waiting' });
  assert.equal(snap.queueSize, 3);
  const queue = () => JSON.parse(readFileSync(join(home, '.session-orchestrator', 'queue.json'), 'utf8'));
  scan('--queue', 'local_4', 'null', 'local_4');
  assert.deepEqual([queue().orchestrator, queue().items], ['local_4', [{ sessionId: null }, { sessionId: 'local_4' }]]);
  assert.ok(Date.now() - Date.parse(queue().at) < 60000);
  assert.match(scan('--next-info'), /^QUEUE_INDEX: 0\nSESSION_ID: "none"$/m);
  assert.throws(() => scan('--queue', 'local_4', '../else'), /usage: --queue/);
  assert.throws(() => scan('--queue', 'local_4', ...new Array(201).fill('null')), /usage: --queue/);
  assert.equal(queue().items.length, 2);
  scan('--queue', 'local_2');
  assert.equal(JSON.parse(scan('--once', '--json')).queueSize, 2);
  const own = [scan('--next-info'), scan('--next-info')];
  assert.ok(own.every((s) => /^QUEUE_SOURCE: live\nWAITING: 2$/m.test(s) && !/local_2/.test(s)));
  scan('--queue', 'local_4');
  const status = scan('--status');
  assert.match(status, /^OPEN: 6\nNEEDS_YOU: 3$/m);
  assert.match(status, /^ROW: "Title 2" \| "[^"]*" \| "local_2" \| .* \| "blue or green\?"$/m);
  assert.match(status, /^ROW: "Title 3" .* needs an approval/m);
  assert.match(status, /^WORKING: 1\nDONE: 1\nIDLE: \d$/m);
  assert.match(scan('--open', 'title', '4'), /^MATCHES: 1\nSTATE: done\nSAID: ".*\n(?:.*\n)*SESSION_ID: "local_4"$/m);
  assert.match(scan('--open', 'title'), /^MATCHES: 6\nROW: /);
  assert.equal(scan('--open', 'zebra').trim(), 'MATCHES: 0');
  const seen = [scan('--next-info'), scan('--next-info'), scan('--next-info')];
  assert.ok(seen.every((s) => /^QUEUE_SOURCE: live$/m.test(s) && /^WAITING: 3$/m.test(s)));
  assert.ok(seen.some((s) => /^ASK: "left or right\?"$/m.test(s) && /^SESSION_ID: "local_6"$/m.test(s) && /^RUNNING: false$/m.test(s)));
  assert.ok(seen.some((s) => /^ASK: "blue or green\?"$/m.test(s) && /^SESSION_ID: "local_2"$/m.test(s) && /^NEEDS_APPROVAL: false$/m.test(s) && /^RUNNING: true$/m.test(s)));
  assert.ok(seen.some((s) => /^SESSION_ID: "local_3"$/m.test(s) && /^NEEDS_APPROVAL: true$/m.test(s)));
  scan('--drop', 'local_2');
  scan('--drop', 'local_6');
  assert.match(scan('--next-info'), /^SESSION_ID: "local_3"$/m);
  assert.equal(JSON.parse(scan('--once', '--json')).queueSize, 1);
});
