import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBridge } from '../lib/slack-bridge.mjs';
import { readDelivery } from '../lib/claude-cli.mjs';
import { parseFrame } from '../lib/slack-api.mjs';
import { clip, findByWords, formatItem, formatStatus, parseCommand } from '../lib/slack-text.mjs';
import { markSeen, readSeen } from '../lib/seen.mjs';

const NOW = 1800000000000;
const base = { uuid: 'u1', local: 'local_1', title: 'Tidy the parser', name: 'Tidy the parser', project: 'atlas', rank: 0, offAir: false, mode: 'auto', state: 'needs-you', needsYou: true, approval: false, stopped: false, line: 'A or B?', body: 'Two ways to do it.', since: NOW - 60000, link: 'https://claude.ai/code/session_1' };
const other = { ...base, uuid: 'u2', local: 'local_2', title: 'Paint the fence', name: 'Paint the fence', project: 'beacon', line: 'blue?', link: 'https://claude.ai/code/session_2' };

function setup(sessions = [{ ...base }, { ...other }]) {
  const dir = mkdtempSync(join(tmpdir(), 'so-slack-'));
  const seenFile = join(dir, 'seen.json');
  const calls = new Array(), sent = new Array(), asked = new Array(), focused = new Array();
  const time = { now: NOW };
  const history = new Array(), refused = new Array();
  const hold = { until: Promise.resolve() };
  const make = () => createBridge({
    user: 'U1', channel: 'C1', stateFile: join(dir, 'state.json'),
    slack: async (method, params) => {
      if (method === 'chat.postMessage' && refused.length) throw new Error(refused.shift());
      calls.push({ method, ...params });
      if (method !== 'conversations.history') return { ok: true, ts: String(calls.length) + '.000' };
      const from = Number(params.cursor || 0), to = from + Number(params.limit);
      return { ok: true, messages: history.slice(from, to), response_metadata: { next_cursor: to < history.length ? String(to) : '' } };
    },
    sessions: () => sessions,
    readSeen: () => readSeen(seenFile),
    markSeen: (item, o) => markSeen(item, { ...o, file: seenFile, now: time.now++ }),
    focus: (item) => focused.push(item.local),
    send: async (name, text) => { sent.push([name, text]); await hold.until; return { ok: true, exact: true }; },
    ask: async (text) => { asked.push(text); return 'An answer'; },
    log: () => {}, clock: () => time.now,
  });
  const bridge = make();
  let n = 0;
  const type = (text, extra = {}, on = bridge) => on.receive({ type: 'message', user: 'U1', channel: 'C1', text, ts: (time.now / 1000 + ++n / 1000).toFixed(6), ...extra });
  const posts = () => calls.filter((c) => c.method === 'chat.postMessage');
  const last = () => posts()[posts().length - 1];
  const said = () => last().blocks[0].text;
  return { bridge, make, type, posts, last, said, sent, asked, focused, calls, time, sessions, history, refused, hold };
}

test('parseCommand knows the short words and passes the rest on', () => {
  for (const t of ['next', 'Next', 'skip', "what's next?", 'what\u2019s next', 'whats next']) assert.equal(parseCommand(t).kind, 'next', t);
  for (const t of ['status', 'sweep']) assert.equal(parseCommand(t).kind, 'status', t);
  assert.deepEqual(parseCommand('open the fence'), { kind: 'open', words: 'the fence' });
  assert.deepEqual(parseCommand('? what broke'), { kind: 'ask', text: 'what broke' });
  assert.deepEqual(parseCommand('1, then a &lt; b &amp; see <https://example.com/x|the page>'), { kind: 'say', text: '1, then a < b & see https://example.com/x' });
  for (const t of ['n', 's', 'y', '1']) assert.equal(parseCommand(t).kind, 'say', t);
  assert.equal(parseCommand('next to the button, add a label').kind, 'say');
  assert.equal(parseCommand('drop the old table').kind, 'say');
});

test('only the configured user in the configured channel is heard', async () => {
  const t = setup();
  await t.type('next', { user: 'U2' });
  await t.type('next', { channel: 'C2' });
  await t.type('next', { bot_id: 'B1' });
  await t.type('next', { subtype: 'message_changed' });
  assert.equal(t.calls.length, 0);
  await t.type('next');
  assert.match(t.said(), /Tidy the parser/);
});

test('next goes round the line and an answer goes to the session on screen', async () => {
  const t = setup();
  await t.type('next');
  assert.match(t.said(), /A or B\?/);
  assert.match(t.said(), /2 waiting/);
  await t.type('next');
  assert.match(t.said(), /Paint the fence/);
  await t.type('blue, "please" & thanks');
  assert.deepEqual(t.sent, [['Paint the fence', 'blue, "please" & thanks']]);
  assert.match(t.said(), /Sent to \*\*Paint the fence\*\*/);
  assert.deepEqual(t.focused, ['local_1', 'local_2']);
  assert.equal(t.asked.length, 0);
});

test('a reply in a thread goes to the session of that thread', async () => {
  const t = setup();
  await t.type('next');
  const first = String(t.calls.findIndex((c) => c.method === 'chat.postMessage') + 1) + '.000';
  await t.type('next');
  await t.type('A', { thread_ts: first });
  assert.deepEqual(t.sent, [['Tidy the parser', 'A']]);
  assert.equal(t.last().thread_ts, first);
});

test('text goes to Claude when no session is on screen, or when it was an hour ago', async () => {
  const t = setup();
  await t.type('what is going on with the fence');
  await t.type('next');
  t.time.now += 61 * 60000;
  await t.type('ship it');
  assert.deepEqual(t.asked, ['what is going on with the fence', 'ship it']);
  assert.equal(t.sent.length, 0);
});

test('bypass sessions, approvals and shared names are never messaged', async () => {
  for (const change of [{ mode: 'bypassPermissions' }, { approval: true, line: 'permission prompt' }]) {
    const t = setup([{ ...base, ...change }]);
    await t.type('next');
    await t.type('yes');
    assert.equal(t.sent.length, 0);
    assert.match(t.said(), /^Not sent\..*session_1/s);
  }
  const twins = setup([{ ...base }, { ...other, name: base.name, needsYou: false }]);
  await twins.type('next');
  await twins.type('yes');
  assert.equal(twins.sent.length, 0);
  assert.match(twins.said(), /Two running sessions/);
});

test('a session that is not running is shown, and an answer to it is refused with the reason', async () => {
  const t = setup([{ ...base, stopped: true, name: '', link: '' }]);
  await t.type('next');
  assert.match(t.said(), /A or B\?/);
  assert.match(t.said(), /not running right now, so open it in the Claude app/);
  await t.type('A');
  assert.deepEqual(t.sent, []);
  assert.match(t.said(), /^Not sent\. It is not running right now/);
  await t.type('open parser');
  assert.match(t.said(), /Tidy the parser/);
});

test('status counts sessions that are not running and lists what stopped halfway', () => {
  const cut = { ...other, stopped: true, state: 'stopped', needsYou: false, line: 'CI is running', link: '' };
  const said = formatStatus([{ ...base, stopped: true, link: '' }, cut, { ...base, state: 'done', needsYou: false }], NOW);
  assert.match(said, /Needs you: 1[\s\S]*Tidy the parser \(atlas\): A or B\? \u00b7 1 min ago \u00b7 not running/);
  assert.match(said, /Stopped before finishing: 1[\s\S]*- Paint the fence: CI is running/);
  assert.match(said, /0 working \u00b7 1 done$/);
  const many = formatStatus(Array.from({ length: 27 }, (_, n) => ({ ...base, title: 'Task ' + n })), NOW);
  assert.match(many, /Task 24\b[\s\S]*and 2 more/);
});

test('drop hides an item until it says something new', async () => {
  const t = setup();
  await t.type('next');
  await t.type('drop');
  assert.match(t.said(), /Dropped \*\*Tidy the parser\*\*[\s\S]*Paint the fence/);
  await t.type('drop');
  assert.match(t.said(), /Nothing needs you right now/);
  t.sessions[0].since += 5000;
  await t.type('next');
  assert.match(t.said(), /Tidy the parser/);
});

test('commands behind a slow one survive a restart, and the slow one is not repeated', async () => {
  const t = setup();
  await t.type('open fence');
  const thread = String(t.calls.findIndex((c) => c.method === 'chat.postMessage') + 1) + '.000';
  t.hold.until = new Promise(() => {});
  t.type('slow one');
  t.type('in the thread', { thread_ts: thread });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(t.sent, [['Paint the fence', 'slow one']]);
  t.hold.until = Promise.resolve();
  const again = t.make();
  await again.catchUp();
  await again.catchUp();
  assert.deepEqual(t.sent, [['Paint the fence', 'slow one'], ['Paint the fence', 'in the thread']]);
});

test('text with no session on screen says it was taken as a question', async () => {
  const t = setup();
  await t.type('ship it');
  assert.match(t.said(), /^This did not go to a session[\s\S]*An answer$/);
  await t.type('? what broke');
  assert.equal(t.said(), 'An answer');
  assert.deepEqual(t.sent, []);
});

test('a broken frame from Slack is skipped', () => {
  assert.deepEqual(parseFrame('{"type":"hello"}'), { type: 'hello' });
  for (const bad of ['', 'not json', 'null', '{"type":']) assert.deepEqual(parseFrame(bad), {});
});

test('a delivered message is not called failed when Slack refuses the confirmation', async () => {
  const t = setup();
  await t.type('open fence');
  const before = t.posts().length;
  t.refused.push('chat.postMessage: ratelimited');
  await t.type('blue');
  assert.deepEqual(t.sent, [['Paint the fence', 'blue']]);
  assert.equal(t.posts().length, before);
  assert.equal(t.bridge.following(), 1);
});

test('a message buried under a long history is still found', async () => {
  const t = setup();
  await t.bridge.catchUp();
  const at = (n) => (t.time.now / 1000 + n / 1000).toFixed(6);
  t.history.push(...Array.from({ length: 450 }, (_, n) => ({ type: 'message', bot_id: 'B1', user: 'U9', text: 'noise', ts: at(900 - n) })));
  t.history.push({ type: 'message', user: 'U1', text: 'open fence', ts: at(2) }, { type: 'message', user: 'U1', text: 'help', ts: at(1) });
  await t.bridge.catchUp();
  assert.equal(t.calls.filter((c) => c.method === 'conversations.history').length, 3);
  assert.equal(t.posts().length, 2);
  assert.match(t.said(), /Paint the fence/);
});

test('a message Claude delivered before it was cut off counts as sent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'so-claude-'));
  const bin = join(dir, 'claude'), cli = new URL('../lib/claude-cli.mjs', import.meta.url).href;
  const script = (receipt) => `#!${process.execPath}
let input = '';
process.stdin.on('data', (d) => { input += d; }).on('end', () => {
  const call = JSON.parse(input.split('\\n').find((l) => l.startsWith('{')));
  console.log(JSON.stringify({ message: { content: [{ type: 'tool_use', id: 't', name: 'SendMessage', input: call }] } }));
  ${receipt ? `console.log(JSON.stringify({ message: { content: [{ type: 'tool_result', tool_use_id: 't', content: '{"success":true}' }] } }));` : ''}
  process.exitCode = 1;
});
`;
  const send = (receipt) => {
    writeFileSync(bin, script(receipt), { mode: 0o700 });
    const code = `import { sendToSession } from ${JSON.stringify(cli)}; console.log(JSON.stringify(await sendToSession('A', 'hi').catch((e) => e.message)));`;
    return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, HOME: dir, CLAUDE_BIN: bin }, encoding: 'utf8' }));
  };
  assert.deepEqual(send(true), { ok: true, exact: true, stray: false });
  assert.match(send(false), /^Claude did not answer/);
});

test('an answer Slack refuses is tried again and does not hold up the others', async () => {
  const t = setup();
  await t.type('open fence');
  await t.type('A');
  await t.type('open parser');
  await t.type('B');
  Object.assign(t.sessions[1], { state: 'done', needsYou: false, body: 'Fence done.', since: t.time.now + 1000 });
  Object.assign(t.sessions[0], { state: 'done', needsYou: false, body: 'Parser done.', since: t.time.now + 1000 });
  const before = t.posts().length;
  t.refused.push('chat.postMessage: internal_error');
  await t.bridge.follow();
  assert.equal(t.posts().length, before + 1);
  assert.match(t.said(), /Parser done/);
  assert.equal(t.bridge.following(), 1);
  await t.bridge.follow();
  await t.bridge.follow();
  assert.equal(t.posts().length, before + 2);
  assert.match(t.said(), /Fence done/);
  assert.equal(t.bridge.following(), 0);
});

test('the answer of a session comes back once, where it was asked', async () => {
  const t = setup();
  await t.type('next');
  const thread = String(t.calls.findIndex((c) => c.method === 'chat.postMessage') + 1) + '.000';
  await t.type('A', { thread_ts: thread });
  const before = t.posts().length;
  await t.bridge.follow();
  assert.equal(t.posts().length, before);
  Object.assign(t.sessions[0], { state: 'working' });
  await t.bridge.follow();
  assert.equal(t.posts().length, before);
  Object.assign(t.sessions[0], { state: 'done', needsYou: false, body: 'Went with A.', line: 'merged', since: t.time.now + 1000 });
  await t.bridge.follow();
  await t.bridge.follow();
  assert.equal(t.posts().length, before + 1);
  assert.match(t.said(), /^<@U1> [\s\S]*Went with A\./);
  assert.equal(t.last().thread_ts, thread);
  await t.type('and in the channel');
  assert.equal(t.last().thread_ts, undefined);
  Object.assign(t.sessions[0], { body: 'Did that too.', since: t.time.now + 1000 });
  await t.bridge.follow();
  assert.match(t.said(), /Did that too\./);
  assert.equal(t.last().thread_ts, undefined);
});

test('an item shown by another process is the one a reply answers', async () => {
  const t = setup();
  await t.type('next');
  await t.make().next('Ready.');
  const shown = String(t.calls.length) + '.000';
  assert.match(t.said(), /Ready\.[\s\S]*Paint the fence/);
  await t.type('blue');
  await t.type('next');
  await t.type('really blue', { thread_ts: shown });
  assert.deepEqual(t.sent, [['Paint the fence', 'blue'], ['Paint the fence', 'really blue']]);
});

test('a restart keeps the place, repeats nothing, and old messages are not acted on', async () => {
  const t = setup();
  await t.type('next');
  const again = t.make();
  await t.type('A', {}, again);
  assert.deepEqual(t.sent, [['Tidy the parser', 'A']]);
  const missed = { type: 'message', user: 'U1', text: 'B', ts: ((t.time.now + 5000) / 1000).toFixed(6) };
  t.history.push(missed);
  t.time.now += 20 * 60000;
  await again.catchUp();
  await again.catchUp();
  assert.equal(t.sent.length, 1);
  assert.match(t.said(), /asleep or offline/);
  assert.equal(t.posts().filter((p) => /asleep/.test(p.blocks[0].text)).length, 1);
});

test('off-air sessions stay out of Slack', async () => {
  const t = setup([{ ...base, offAir: true }, { ...other }]);
  await t.type('status');
  assert.doesNotMatch(t.said(), /Tidy/);
  await t.type('open parser');
  assert.match(t.said(), /No open session/);
});

test('session text cannot ping the channel, and long text keeps its end', () => {
  assert.doesNotMatch(formatItem({ ...base, body: 'hey <!channel> and <@U9>' }, { now: NOW }), /<[!@]/);
  const long = clip('start\n' + 'x'.repeat(4000) + '\nthe question', 1000);
  assert.ok(long.length < 1100 && long.endsWith('the question'));
  assert.equal(clip('one long line', 8), 'one long\u2026');
});

test('a working session says so instead of looking silent', () => {
  const text = formatItem({ ...base, state: 'working', needsYou: false, body: '', line: '' }, { now: NOW });
  assert.match(text, /working right now/);
  assert.doesNotMatch(text, /has not said anything|min ago/);
});

test('status groups sessions and links the ones that need you', () => {
  const s = formatStatus([base, { ...other, needsYou: false, state: 'working', line: '' }, { ...other, needsYou: false, state: 'idle' }], NOW);
  assert.match(s, /\*\*Needs you: 1\*\*\n\n- \[Tidy the parser\]\(https:\/\/claude\.ai\/code\/session_1\) \(atlas\): A or B\?/);
  assert.match(s, /1 working \u00b7 0 done \u00b7 1 idle$/);
  assert.equal(formatStatus([]), 'No sessions are open on the Mac.');
});

test('open finds the best title match', () => {
  assert.deepEqual(findByWords([base, other], 'paint fence').map((s) => s.uuid), ['u2']);
  assert.deepEqual(findByWords([base, other], 'the').map((s) => s.uuid), ['u1', 'u2']);
  assert.deepEqual(findByWords([base, other], 'zebra'), []);
});

test('readDelivery trusts the receipt, not the model', () => {
  const frames = (input, result) => [{ message: { content: [{ type: 'tool_use', id: 't', name: 'SendMessage', input }] } }, { message: { content: [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text: result }] }] } }, { type: 'result', result: 'done' }];
  assert.deepEqual(readDelivery(frames({ to: 'A', message: 'hi' }, '{"success":true}'), 'A', 'hi'), { ok: true, exact: true, stray: false });
  assert.deepEqual(readDelivery(frames({ to: 'A', message: 'hello' }, '{"success":true}'), 'A', 'hi'), { ok: true, exact: false, stray: false });
  const both = [...frames({ to: 'A', message: 'hi' }, '{"success":true}'), { message: { content: [{ type: 'tool_use', id: 'x', name: 'SendMessage', input: { to: 'B', message: 'hi' } }] } }];
  assert.deepEqual(readDelivery(both, 'A', 'hi'), { ok: true, exact: true, stray: true });
  assert.equal(readDelivery(frames({ to: 'B', message: 'hi' }, '{"success":true}'), 'A', 'hi').ok, false);
  assert.equal(readDelivery(frames({ to: 'A', message: 'hi' }, '{"success":false}'), 'A', 'hi').ok, false);
  assert.equal(readDelivery([{ type: 'result', result: 'done' }], 'A', 'hi').ok, false);
});
