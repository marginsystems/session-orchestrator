import { createServer } from 'node:http';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { homedir } from 'node:os';
import { join, basename, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isHumanPrompt } from './lib/prompts.mjs';
import { DATA_DIR, PROJECTS, readRange, readTail, desktopSessions, openRecords, roomId, roomRoot, roomLabel } from './lib/sessions.mjs';
import { SETTINGS_MAX_BYTES, loadSettings, priorityRank, saveSettings, validateSettings } from './lib/settings.mjs';
import { liveSessions, sessionPids } from './lib/live.mjs';
import { archiveCleaner, leftoverTools } from './lib/leftovers.mjs';
import { DASHBOARD_LOG, installDashboard, keepDashboardCurrent, uninstallDashboard } from './lib/dashboard-service.mjs';
import { roster } from './lib/roster.mjs';
import { loadReader } from './lib/processes.mjs';
import { loadText, loadView } from './lib/load.mjs';
import { contextWindow } from './lib/context.mjs';
import { readSeen, markSeen, pickNext, isDropped } from './lib/seen.mjs';
import { rewriteShared } from './lib/shared-file.mjs';
import { findByWords } from './lib/slack-text.mjs';
import { statusRow, statusText } from './lib/status.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PAGE_SCRIPT = /^\/office\/[a-z-]+\.js$/;
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const opt = (n, d) => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const OPTS = {
  once: flag('--once'),
  port: Number(opt('--port', '7777')),
  anonymize: flag('--anonymize-rooms'),
  titles: flag('--show-titles'),
  max: Number(opt('--max', '80')),
};

const FOCUS_FILE = join(DATA_DIR, 'focus.json');
const QUEUE_FILE = join(DATA_DIR, 'queue.json');
const QUEUE_MAX = 200;
const MATCH_ROWS = 10;
const SAID_CHARS = 2800;
const SESSION_ID = /^[A-Za-z0-9_-]{1,100}$/;
const CHECKIN_FILE = join(DATA_DIR, 'checkins.json');
const CHECKIN_MS = 24 * 3600 * 1000;
const FOCUS_MAX_MS = 24 * 3600 * 1000;
const WINDOW_MS = 7 * 24 * 3600 * 1000;
const WORKING_MS = 30 * 1000;
const PENDING_WORKING_MS = 120 * 1000;
const APPROVAL_MS = 15 * 1000;
const SLEEPY_MS = 30 * 60 * 1000;
const EVENT_MS = 10 * 60 * 1000;
const HEAD_BYTES = 128 * 1024;
const MAX_PER_ROOM = 24;
const MAX_ROOMS = 12;

const NAMES = [
  'Fern', 'Moss', 'Juniper', 'Pebble', 'Sage', 'Wren', 'Basil', 'Cedar', 'Clover', 'Ash', 'Willow', 'Hazel',
  'Maple', 'Olive', 'Ivy', 'Rowan', 'Briar', 'Thistle', 'Marlow', 'Reed', 'Lark', 'Birch', 'Alder', 'Sorrel',
  'Tansy', 'Quill', 'Nettle', 'Poppy', 'Linden', 'Aspen', 'Heron', 'Finch', 'Dune', 'Cove', 'Ember', 'Flint',
  'Gale', 'Indigo', 'Jasper', 'Kestrel', 'Lupin', 'Mica', 'Nova', 'Onyx', 'Pip', 'Quartz', 'Rue', 'Slate',
  'Tern', 'Umber', 'Vale', 'Wisp', 'Yarrow', 'Zinnia', 'Acorn', 'Bramble', 'Cinder', 'Drift', 'Echo', 'Fable',
  'Garnet', 'Haze', 'Iris', 'Jade',
];

const sha = (s) => createHash('sha1').update(s).digest('hex');
const num = (s) => parseInt(sha(s).slice(0, 8), 16);

const CWD_RE = /"cwd":"((?:[^"\\]|\\.)*)"/g;

const slugOf = (cwd) => cwd.replace(/[^A-Za-z0-9]/g, '-');

function lastCwd(text, slug) {
  let last = null;
  let launch = null;
  for (const m of text.matchAll(CWD_RE)) {
    let cwd;
    try {
      cwd = JSON.parse('"' + m[1] + '"');
    } catch {
      continue;
    }
    last = cwd;
    if (slugOf(cwd) === slug) launch = cwd;
  }
  return launch || last;
}

const MSG_RE = /<cross-session-message[^>]*?from(?:-session)?=\\?"(local_[0-9a-fA-F-]+)\\?"/g;

function analyzeFile(path, size) {
  const tail = readTail(path, size);
  const slug = basename(dirname(path));
  let cwd = lastCwd(tail, slug);
  if (!cwd || slugOf(cwd) !== slug) cwd = lastCwd(readRange(path, 0, Math.min(size, HEAD_BYTES)), slug) || cwd;
  let last;
  const messages = [];
  const prompts = [];
  const seen = new Set();
  for (const line of tail.split('\n')) {
    if (!line) continue;
    if (!line.startsWith('{')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const content = o.message && o.message.content;
    const texts = typeof content === 'string' ? [content] : Array.isArray(content) && !content.some((b) => b && b.type === 'tool_result') ? content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text) : [];
    if (o.type === 'user' && !o.isSidechain && texts.some((text) => text.includes('<cross-session-message'))) {
      const at = Date.parse(o.timestamp);
      if (Number.isFinite(at)) {
        for (const text of texts) {
          for (const m of text.matchAll(MSG_RE)) {
            const key = m[1] + ':' + Math.floor(at / 10000);
            if (!seen.has(key)) {
              seen.add(key);
              messages.push({ from: m[1], at });
            }
          }
        }
      }
    }
    if (o.type === 'user' && isHumanPrompt(o)) {
      const at = Date.parse(o.timestamp);
      if (Number.isFinite(at)) prompts.push({ at });
    }
    if ((o.type !== 'user' && o.type !== 'assistant') || o.isSidechain) continue;
    const c = o.message && o.message.content;
    const blocks = Array.isArray(c) ? c : [];
    if (o.type === 'assistant') {
      last = { kind: blocks.some((b) => b && b.type === 'tool_use') ? 'tool_use' : 'reply' };
    } else {
      last = { kind: blocks.some((b) => b && b.type === 'tool_result') ? 'tool_result' : 'prompt' };
    }
  }
  return { cwd, last: last ?? null, messages, prompts };
}

const fileCache = new Map();
const known = new Set();
const joinAt = new Map();
let scanned = false;

function analyzeCached(path, st) {
  const key = st.mtimeMs + ':' + st.size;
  const hit = fileCache.get(path);
  if (hit && hit.key === key) return hit.value;
  let value;
  try {
    value = analyzeFile(path, st.size);
  } catch {
    value = { cwd: null, last: null, messages: [], prompts: [] };
  }
  fileCache.set(path, { key, value });
  return value;
}

function readFocus(now, desktop) {
  try {
    const f = JSON.parse(readFileSync(FOCUS_FILE, 'utf8'));
    const at = Date.parse(f.at);
    const sid = typeof f.sessionId === 'string' ? f.sessionId : '';
    if (sid && Number.isFinite(at) && at <= now && now - at < FOCUS_MAX_MS) {
      return { uuid: toUuid(sid, desktop), at };
    }
  } catch {}
  return null;
}

const sessionGone = (sid, desktop) => {
  if (typeof sid !== 'string' || !sid || !desktop.available) return false;
  const rec = sid.startsWith('local_') ? desktop.get(sid) : [...desktop.values()].find((r) => r.cli === sid);
  return sid.startsWith('local_') ? !rec || rec.archived === true : Boolean(rec && rec.archived);
};

const toUuid = (sid, desktop) => {
  if (typeof sid !== 'string' || !sid) return '';
  const uuid = sid.startsWith('local_') ? (desktop.get(sid) || {}).cli : sid;
  return typeof uuid === 'string' ? uuid : '';
};

const NO_QUEUE = { kept: false, uuids: new Array(), slots: new Array(), gone: new Array(), size: 0, orchestrator: '' };

function liveQueue(desktop, file) {
  const seen = readSeen();
  const self = file.kept ? file.orchestrator : '';
  return roster({ desktop, settings }).filter((s) => s.needsYou && s.uuid !== self && !isDropped(s, seen));
}

function currentQueue(now, desktop, source) {
  const file = readQueue(now, desktop, source);
  if (file.size) return file;
  const uuids = liveQueue(desktop, file).map((s) => s.uuid);
  return { ...file, uuids, slots: uuids, gone: uuids.map(() => false), size: uuids.length };
}

function readQueue(now, desktop, source) {
  try {
    const f = source === undefined ? JSON.parse(readFileSync(QUEUE_FILE, 'utf8')) : source;
    const at = Date.parse(f.at);
    if (!Number.isFinite(at) || at > now + 60000 || now - at >= FOCUS_MAX_MS || !Array.isArray(f.items)) return { ...NO_QUEUE, orchestrator: toUuid(f.orchestrator, desktop) };
    const items = f.items.slice(0, QUEUE_MAX);
    const uuids = [];
    const slots = [];
    const gone = [];
    for (const it of items) {
      const sid = typeof it === 'string' ? it : it && it.sessionId;
      const isGone = sessionGone(sid, desktop);
      const uuid = isGone ? '' : toUuid(sid, desktop);
      const fresh = uuid !== '' && !uuids.includes(uuid);
      if (fresh) uuids.push(uuid);
      slots.push(fresh ? uuid : '');
      gone.push(isGone);
    }
    return { kept: true, uuids, slots, gone, size: items.length - gone.filter(Boolean).length, orchestrator: toUuid(f.orchestrator, desktop) };
  } catch {
    return { ...NO_QUEUE };
  }
}

let settings = loadSettings();

const anonymizing = () => OPTS.anonymize || settings.anonymize;
const showingTitles = () => OPTS.titles || settings.titles;
const onAirRooms = () => new Set(settings.onAir);

let seatsNow = new Map();

function scanFull(now = Date.now(), queueSource) {
  const desktop = desktopSessions();
  const cliToLocal = new Map();
  for (const rec of desktop.values()) cliToLocal.set(rec.cli, rec);
  const listed = new Set(openRecords(desktop).map((rec) => rec.cli));

  const found = [];
  let dirs = [];
  try {
    dirs = readdirSync(PROJECTS);
  } catch {}
  for (const d of dirs) {
    let files;
    try {
      files = readdirSync(join(PROJECTS, d));
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.endsWith('.jsonl')) continue;
      const p = join(PROJECTS, d, f);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      const uuid = f.slice(0, -6);
      if (!st.isFile() || (desktop.size ? !listed.has(uuid) : now - st.mtimeMs > WINDOW_MS)) continue;
      found.push({ p, uuid, mtime: st.mtimeMs, st });
    }
  }
  found.sort((a, b) => b.mtime - a.mtime);
  if (!scanned) {
    for (const f of found) known.add(f.uuid);
    scanned = true;
  } else {
    for (const f of found) {
      if (known.has(f.uuid)) continue;
      known.add(f.uuid);
      if (now - f.st.birthtimeMs < WINDOW_MS) joinAt.set(f.uuid, now);
    }
  }

  const wanted = readFocus(now, desktop);
  const focusUuid = wanted ? wanted.uuid : '';

  const rooms = new Map();
  const picked = [];
  const queueFile = currentQueue(now, desktop, queueSource);
  const live = liveSessions();
  const queued = queueFile.uuids;
  const streaming = settings.streamer;
  const air = onAirRooms();
  const first = [focusUuid, ...queued].map((u) => found.find((s) => s.uuid === u)).filter((s) => s !== undefined);
  const candidates = [...new Set([...first, ...found])];
  for (const s of candidates) {
    if (picked.length >= OPTS.max) break;
    const info = analyzeCached(s.p, s.st);
    if (!info.cwd) continue;
    const root = roomRoot(info.cwd);
    let room = rooms.get(root);
    if (!room) {
      if (rooms.size >= MAX_ROOMS) continue;
      room = { root, count: 0, id: roomId(root) };
      rooms.set(root, room);
    }
    if (room.count >= MAX_PER_ROOM) continue;
    room.count++;
    picked.push({ ...s, info, room });
  }
  picked.sort((a, b) => b.mtime - a.mtime);
  const airUuids = new Set(picked.filter((s) => !streaming || air.has(s.room.id)).map((s) => s.uuid));
  const slotOnAir = queueFile.slots.map((u, i) => !queueFile.gone[i] && (!streaming || (u !== '' && airUuids.has(u))));
  const queuedAir = queued.filter((u) => airUuids.has(u));
  const waitingSet = new Set(queuedAir);

  const names = new Set();
  const byUuid = new Map();
  const agents = [];
  for (const s of picked) {
    const age = now - s.mtime;
    const kind = s.info.last && s.info.last.kind;
    const mode = cliToLocal.get(s.uuid)?.mode || '';
    const reported = live.get(s.uuid)?.status || '';
    const stopped = live.size > 0 && !live.has(s.uuid);
    const pending = !stopped && age < PENDING_WORKING_MS && (kind === 'tool_use' || kind === 'prompt');
    let state = 'idle';
    if (reported ? reported === 'busy' : age < WORKING_MS || pending) state = 'working';
    const overdue = !stopped && kind === 'tool_use' && age >= APPROVAL_MS && mode !== '' && mode !== 'bypassPermissions' && !cliToLocal.get(s.uuid)?.routine;
    const approval = reported ? reported === 'waiting' : overdue;
    if (approval) state = 'idle';
    if (waitingSet.has(s.uuid) && !approval) state = 'waiting';
    let name = NAMES[num(s.uuid) % NAMES.length];
    for (let n = 2; names.has(name); n++) name = NAMES[num(s.uuid) % NAMES.length] + ' ' + n;
    names.add(name);
    const agent = { id: 'a' + sha(s.uuid).slice(0, 8), name, room: s.room.id, state };
    if (state === 'idle' && age > SLEEPY_MS && !approval) agent.sleepy = true;
    if (mode === 'bypassPermissions') agent.perm = 'bypass';
    else if (mode === 'auto') agent.perm = 'auto';
    if (approval) agent.approval = true;
    if (showingTitles() && !(streaming && !air.has(s.room.id))) {
      const rec = cliToLocal.get(s.uuid);
      if (rec && rec.title) agent.title = String(rec.title);
    }
    byUuid.set(s.uuid, agent);
    agents.push({ agent, s, state });
  }

  const events = [];
  for (const { agent, s } of agents) {
    for (const m of s.info.messages) {
      if (now - m.at > EVENT_MS) continue;
      const rec = desktop.get(m.from);
      const sender = rec && byUuid.get(rec.cli);
      const from = sender ? sender.id : 'visitor';
      events.push({ id: 'e' + sha(from + agent.id + Math.floor(m.at / 1000)).slice(0, 10), kind: 'message', at: m.at, from, to: agent.id });
    }
    for (const p of s.info.prompts) {
      if (now - p.at > EVENT_MS || s.uuid === queueFile.orchestrator) continue;
      events.push({ id: 'p' + sha('boss' + agent.id + Math.floor(p.at / 1000)).slice(0, 10), kind: 'boss_visit', at: p.at, to: agent.id });
    }
    const joined = joinAt.get(s.uuid);
    if (joined !== undefined && now - joined < EVENT_MS) events.push({ id: 'j' + sha('join' + s.uuid).slice(0, 10), kind: 'join', at: joined, agentId: agent.id });
  }
  events.sort((a, b) => a.at - b.at);

  const target = focusUuid ? byUuid.get(focusUuid) : null;
  const focused = focusUuid ? agents.find((x) => x.s.uuid === focusUuid) : undefined;
  const answered = !!wanted && !!focused && [...focused.s.info.prompts, ...focused.s.info.messages].some((p) => p.at > wanted.at);
  const focus = wanted && !answered && !(target && target.approval) ? { agentId: target ? target.id : 'visitor', at: wanted.at } : null;

  const ordered = [...rooms.values()].sort((a, b) => {
    const ra = priorityRank(a, settings.order), rb = priorityRank(b, settings.order);
    if (ra !== rb) return ra < rb ? -1 : 1;
    return roomLabel(a.root).localeCompare(roomLabel(b.root));
  });
  const shownLabel = (r, i) => (anonymizing() ? 'Room ' + String.fromCharCode(65 + (i % 26)) + (i >= 26 ? Math.floor(i / 26) : '') : roomLabel(r.root));
  const outRooms = ordered.map((r, i) => ({ id: r.id, label: shownLabel(r, i), ...(streaming && !air.has(r.id) ? { offAir: true } : {}) }));
  const foundUuids = new Set(found.map((s) => s.uuid));
  const queue = queuedAir.filter((u) => foundUuids.has(u)).map((u) => byUuid.get(u)?.id || 'a' + sha(u).slice(0, 8));
  const line = queueFile.slots.filter((u, i) => slotOnAir[i]).map((u) => { const a = u ? byUuid.get(u) : undefined; return a ? a.id : null; });
  const snap = { generatedAt: now, rooms: outRooms, agents: agents.map((a) => a.agent), events, focus, queue, queueSize: line.length, deferred: queueFile.size - line.length, line };
  const labels = new Map(outRooms.map((r) => [r.id, r.label]));
  seatsNow = new Map(agents.map(({ agent, s }) => [s.uuid, { id: agent.id, name: agent.name, room: agent.room, label: labels.get(agent.room) ?? '' }]));
  const rank = new Map(ordered.map((r, i) => [r.id, i]));
  const asleep = agents
    .filter(({ s, state, agent }) => state === 'idle' && !agent.approval && now - s.mtime > SLEEPY_MS && s.uuid !== queueFile.orchestrator && (!streaming || air.has(s.room.id)))
    .sort((a, b) => (rank.get(a.s.room.id) ?? 0) - (rank.get(b.s.room.id) ?? 0) || a.s.mtime - b.s.mtime)
    .map(({ s }) => s.uuid);
  return { snap, slotOnAir, asleep };
}

const scan = (now) => scanFull(now).snap;

function counts(snap) {
  const c = { working: 0, waiting: 0, idle: 0 };
  for (const a of snap.agents) c[a.state]++;
  return `rooms=${snap.rooms.length} agents=${snap.agents.length} working=${c.working} waiting=${c.waiting} idle=${c.idle} events=${snap.events.length}`;
}

const readLoad = loadReader();

async function currentLoad() {
  const live = liveSessions();
  const desktop = desktopSessions();
  const reading = await readLoad([...live.values()], new Map([...desktop.values()].map((r) => [r.cli, r.local])));
  return loadView({ reading, live, desktop, seats: seatsNow, settings, anonymize: anonymizing() });
}

const PROBE_MS = 5000;
const START_MS = 60 * 1000;
const LOAD_WAIT_MS = 30 * 1000;
const LOAD_PAUSE_MS = 3200;
const LOAD_READINGS = 5;

const URL_BASE = `http://127.0.0.1:${OPTS.port}`;

function probe() {
  return new Promise((resolve) => {
    const req = request({ host: '127.0.0.1', port: OPTS.port, path: '/state.json', timeout: PROBE_MS }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.end();
  });
}

function serverLoad() {
  return new Promise((resolve) => {
    const req = request({ host: '127.0.0.1', port: OPTS.port, path: '/load.json', timeout: LOAD_WAIT_MS }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        try { resolve(res.statusCode === 200 ? JSON.parse(body) : null); } catch { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => req.destroy());
    req.end();
  });
}

async function measuredLoad() {
  let view = await serverLoad();
  const ask = view ? serverLoad : currentLoad;
  if (!view) scan();
  for (let i = 0; i < LOAD_READINGS && !view?.ready; i++) {
    if (view) await new Promise((r) => setTimeout(r, LOAD_PAUSE_MS));
    view = (await ask()) ?? view;
  }
  return view;
}

function contextUsage(path, size) {
  let tokens = 0, model = '';
  for (const line of readTail(path, size).split('\n')) {
    let message;
    try { message = JSON.parse(line).message; } catch { continue; }
    const usage = message?.usage;
    if (message?.model === '<synthetic>') continue;
    if (usage && Number.isFinite(usage.input_tokens) && Number.isFinite(usage.cache_creation_input_tokens) && Number.isFinite(usage.cache_read_input_tokens)) {
      tokens = usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens;
      model = typeof message.model === 'string' ? message.model : '';
    }
  }
  return { tokens, model };
}

function recentCheckins(now, desktop) {
  const out = new Set();
  try {
    const f = JSON.parse(readFileSync(CHECKIN_FILE, 'utf8'));
    for (const it of Array.isArray(f.items) ? f.items : []) {
      const at = Date.parse(it && it.at);
      if (Number.isFinite(at) && at <= now + 60000 && now - at < CHECKIN_MS) out.add(toUuid(it.sessionId, desktop));
    }
  } catch {}
  return out;
}

function sessionLines(sid, rec, uuid, now) {
  let file = '';
  try {
    for (const d of readdirSync(PROJECTS)) {
      const p = join(PROJECTS, d, uuid + '.jsonl');
      try {
        if (statSync(p).isFile()) { file = p; break; }
      } catch {}
    }
  } catch {}
  let project = 'unknown', tokens = 0, model = '';
  if (file) {
    let st;
    try { st = statSync(file); } catch {}
    if (st) {
      const info = analyzeCached(file, st);
      if (info.cwd) project = roomLabel(roomRoot(info.cwd));
      ({ tokens, model } = contextUsage(file, st.size));
    }
  }
  const windowSize = contextWindow(model);
  return [
    'SESSION_ID: ' + JSON.stringify(sid),
    'TITLE: ' + JSON.stringify(rec && rec.title ? String(rec.title) : 'unknown'),
    'TITLE_AVAILABLE: ' + Boolean(rec && rec.title),
    'PROJECT: ' + JSON.stringify(project),
    'CONTEXT_TOKENS: ' + (tokens || 'unknown'),
    'CONTEXT_MODEL: ' + JSON.stringify(model || 'unknown'),
    'CONTEXT_PERCENT: ' + (tokens && windowSize ? Math.round((tokens / windowSize) * 100) : 'unknown'),
    'CHECKED_AT: ' + new Date(now).toISOString(),
  ].join('\n');
}

function checkIn(now, desktop, full, head) {
  const asked = recentCheckins(now, desktop);
  const byCli = new Map([...desktop.values()].map((r) => [r.cli, r]));
  const uuid = full.asleep.find((u) => !asked.has(u) && byCli.get(u)?.title);
  const rec = uuid ? byCli.get(uuid) : undefined;
  if (!uuid || !rec) return head;
  return head + '\nCHECK_IN: idle\n' + sessionLines(rec.local, rec, uuid, now);
}

const openLines = (item, now) => [
  'ASK: ' + JSON.stringify(item.line),
  'NEEDS_APPROVAL: ' + item.approval,
  'RUNNING: ' + !item.stopped,
  sessionLines(item.local || item.uuid, { title: item.title }, item.uuid, now),
];

const onAirSessions = () => roster({ settings }).filter((s) => !s.offAir);

function openInfo(words) {
  const now = Date.now();
  const found = findByWords(onAirSessions(), words);
  if (found.length !== 1) return ['MATCHES: ' + found.length, ...found.slice(0, MATCH_ROWS).map((s) => statusRow(s, now))].join('\n');
  markSeen(found[0], { now });
  return ['MATCHES: 1', 'STATE: ' + found[0].state, 'SAID: ' + JSON.stringify(found[0].body.slice(-SAID_CHARS)), ...openLines(found[0], now)].join('\n');
}

function keepQueue([orchestrator = '', ...ids]) {
  if (ids.length > QUEUE_MAX || ![orchestrator, ...ids].every((id) => SESSION_ID.test(id))) return false;
  rewriteShared(QUEUE_FILE, () => ({ at: new Date().toISOString(), orchestrator, items: ids.map((id) => ({ sessionId: id === 'null' ? null : id })) }));
  return true;
}

function nextInfo() {
  const now = Date.now();
  const desktop = desktopSessions();
  let queueSource;
  let items = [];
  try {
    queueSource = JSON.parse(readFileSync(QUEUE_FILE, 'utf8'));
    const at = Date.parse(queueSource.at);
    if (Number.isFinite(at) && at <= now + 60000 && now - at < FOCUS_MAX_MS && Array.isArray(queueSource.items)) items = queueSource.items.slice(0, QUEUE_MAX);
  } catch {}
  const file = readQueue(now, desktop, queueSource);
  if (!file.size) {
    const waiting = liveQueue(desktop, file);
    const onAir = waiting.filter((s) => !s.offAir);
    const item = pickNext(onAir, readSeen());
    if (item) {
      markSeen(item, { now });
      return ['QUEUE_SOURCE: live', 'WAITING: ' + onAir.length, ...openLines(item, now)].join('\n');
    }
    if (waiting.length) return checkIn(now, desktop, scanFull(now, queueSource), 'QUEUE: nothing on air');
  }
  if (!items.length) return checkIn(now, desktop, scanFull(now, queueSource), 'QUEUE: empty');
  const gone = file.gone;
  const goneLine = gone.some(Boolean) ? 'GONE: ' + gone.flatMap((g, i) => (g ? [i] : [])).join(',') + '\n' : '';
  let index = gone.findIndex((g) => !g);
  if (index < 0) return checkIn(now, desktop, scanFull(now, queueSource), goneLine + 'QUEUE: empty');
  if (settings.streamer) {
    const full = scanFull(now, queueSource);
    index = full.slotOnAir.findIndex((ok) => ok);
    if (index < 0) return checkIn(now, desktop, full, goneLine + 'QUEUE: nothing on air');
  }
  const item = items[index];
  const prefix = goneLine + ['QUEUE_INDEX: ' + index, ...(settings.streamer ? ['DEFERRED: ' + index] : [])].join('\n') + '\n';
  const sid = typeof item === 'string' ? item : item && typeof item.sessionId === 'string' ? item.sessionId : '';
  if (!sid) return prefix + 'SESSION_ID: "none"\nTITLE: "none"\nPROJECT: "none"\nCONTEXT_TOKENS: 0\nCONTEXT_PERCENT: unknown';
  const rec = sid.startsWith('local_') ? desktop.get(sid) : [...desktop.values()].find((r) => r.cli === sid);
  return prefix + sessionLines(sid, rec, toUuid(sid, desktop), now);
}

if (flag('--drop')) {
  const sid = opt('--drop', '');
  const item = roster({ settings }).find((s) => sid !== '' && (s.local === sid || s.uuid === sid));
  if (item) markSeen(item, { dropped: true });
  console.log(item ? 'dropped until the session says something new' : 'no open session with that id');
  process.exit(item ? 0 : 1);
}

if (flag('--queue')) {
  const kept = keepQueue(argv.slice(argv.indexOf('--queue') + 1));
  (kept ? console.log : console.error)(kept ? 'queue saved' : 'usage: --queue <orchestrator session id> [<session id> or null, in queue order, at most ' + QUEUE_MAX + ']');
  process.exit(kept ? 0 : 1);
}

if (flag('--status')) {
  console.log(statusText(onAirSessions()));
  process.exit(0);
}

if (flag('--open')) {
  console.log(openInfo(argv.slice(argv.indexOf('--open') + 1).join(' ')));
  process.exit(0);
}

if (flag('--load')) {
  console.log(loadText(await measuredLoad(), Math.max(1, Math.floor(Number(opt('--load', '10'))) || 10)));
  process.exit(0);
}

if (flag('--next-info')) {
  console.log(nextInfo());
  process.exit(0);
}

async function whenRunning(gone = () => false) {
  const giveUp = Date.now() + START_MS;
  while (!(await probe()) && !gone() && Date.now() < giveUp) await new Promise((r) => setTimeout(r, 150));
  return probe();
}

if (flag('--install')) {
  if (process.platform !== 'darwin') {
    console.error('--install sets up a macOS launch agent. Elsewhere, keep "node scan.mjs --clean-up" running yourself.');
    process.exit(1);
  }
  await installDashboard(HERE, OPTS.port);
  const up = await whenRunning();
  (up ? console.log : console.error)(up ? `session-orchestrator is running at ${URL_BASE}, starts when you log in and stops what archived sessions leave behind. Log: ${DASHBOARD_LOG}` : `session-orchestrator did not start. Log: ${DASHBOARD_LOG}`);
  process.exit(up ? 0 : 1);
}

if (flag('--uninstall')) {
  uninstallDashboard();
  console.log('session-orchestrator is stopped and no longer starts when you log in.');
  process.exit(0);
}

if (flag('--ensure')) {
  let exited = false;
  if (!(await keepDashboardCurrent(HERE, OPTS.port)) && !(await probe())) {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...argv.filter((a) => a !== '--ensure')], { detached: true, stdio: 'ignore', cwd: homedir(), env: { ...process.env, SESSION_ORCHESTRATOR_KEEP: '1' } });
    child.unref();
    child.on('exit', () => { exited = true; });
  }
  console.log((await whenRunning(() => exited)) ? `session-orchestrator is running at ${URL_BASE}` : `could not start session-orchestrator on port ${OPTS.port}`);
  process.exit(0);
}

if (OPTS.once) {
  const snap = scan();
  if (flag('--json')) console.log(JSON.stringify(snap, null, 2));
  else console.log(counts(snap));
  process.exit(0);
}

let snapshot = scan();
const SCAN_PAUSE_MS = 2000;
const SCAN_REST = 3;
const REST_AFTER_S = Number(opt('--rest-after', '60'));
const UNWATCHED_MS = (Number.isFinite(REST_AFTER_S) && REST_AFTER_S > 0 ? REST_AFTER_S : 60) * 1000;
let askedAt = Date.now();
let resting = false;

function rescan() {
  if (Date.now() - askedAt > UNWATCHED_MS) {
    resting = true;
    return;
  }
  const started = performance.now();
  try {
    snapshot = scan();
  } catch {}
  setTimeout(rescan, Math.max(SCAN_PAUSE_MS, (performance.now() - started) * SCAN_REST)).unref();
}
setTimeout(rescan, SCAN_PAUSE_MS).unref();

function watched() {
  askedAt = Date.now();
  if (!resting) return;
  resting = false;
  scanned = false;
  rescan();
}

const leftovers = leftoverTools();
const readLeftovers = () => leftovers.read({ live: liveSessions(), running: sessionPids(), desktop: desktopSessions() });
const CLEAN_MS = 30 * 1000;
const sweep = archiveCleaner({ read: readLeftovers, stop: leftovers.stop, log: (line) => console.log(new Date().toISOString() + ' ' + line) });

async function cleanUp() {
  try {
    await sweep();
  } catch (e) {
    console.error(new Date().toISOString() + ' clean-up failed: ' + (e instanceof Error ? e.message : e));
  }
  setTimeout(cleanUp, CLEAN_MS).unref();
}
if (flag('--clean-up')) void cleanUp();

const sameOrigin = (req) => {
  const origin = req.headers.origin;
  if (origin !== `http://127.0.0.1:${OPTS.port}` && origin !== `http://localhost:${OPTS.port}`) return false;
  const site = req.headers['sec-fetch-site'];
  return !site || site === 'same-origin';
};

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('too large'), { code: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function postSettings(req, res, headers) {
  const json = (code, body) => {
    res.writeHead(code, { ...headers, 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  };
  if (!sameOrigin(req)) return json(403, { error: 'cross-origin request refused' });
  if (!/^application\/json(\s*;|$)/i.test(req.headers['content-type'] || '')) return json(415, { error: 'content-type must be application/json' });
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > SETTINGS_MAX_BYTES) {
    req.resume();
    return json(413, { error: 'body too large' });
  }
  let body;
  try {
    body = await readBody(req, SETTINGS_MAX_BYTES);
  } catch (e) {
    return json(e.code === 413 ? 413 : 400, { error: 'unreadable body' });
  }
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return json(400, { error: 'invalid json' });
  }
  const r = validateSettings(parsed);
  if (r.error) return json(400, { error: r.error });
  const next = { ...settings, ...r.value };
  try {
    saveSettings(next);
  } catch {
    return json(500, { error: 'could not save settings' });
  }
  settings = next;
  try {
    snapshot = scan();
  } catch {}
  return json(200, settings);
}

const server = createServer((req, res) => {
  const host = (req.headers.host || '').toLowerCase();
  const okHost = host === `127.0.0.1:${OPTS.port}` || host === `localhost:${OPTS.port}`;
  const path = (req.url || '/').split('?')[0];
  const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
  if (!okHost || (req.method !== 'GET' && !(req.method === 'POST' && path === '/settings'))) {
    res.writeHead(403).end();
    return;
  }
  if (req.method === 'POST') {
    postSettings(req, res, headers).catch(() => {
      if (!res.headersSent) res.writeHead(500, headers);
      res.end();
    });
  } else if (path === '/state.json') {
    watched();
    res.writeHead(200, { ...headers, 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(snapshot));
  } else if (path === '/load.json') {
    watched();
    currentLoad().then((view) => {
      res.writeHead(200, { ...headers, 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(view));
    }).catch(() => res.writeHead(500, headers).end());
  } else if (path === '/settings') {
    res.writeHead(200, { ...headers, 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(settings));
  } else if (path === '/' || path === '/index.html') {
    try {
      const html = readFileSync(join(HERE, 'index.html'));
      res.writeHead(200, { ...headers, 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
    } catch {
      res.writeHead(500, headers).end();
    }
  } else if (PAGE_SCRIPT.test(path)) {
    try {
      const js = readFileSync(join(HERE, path.slice(1)));
      res.writeHead(200, { ...headers, 'content-type': 'text/javascript; charset=utf-8' });
      res.end(js);
    } catch {
      res.writeHead(404, headers).end();
    }
  } else {
    res.writeHead(404, headers).end();
  }
});

server.on('error', (e) => {
  console.error(e instanceof Error && 'code' in e && e.code === 'EADDRINUSE' ? `port ${OPTS.port} is in use, try --port <n>` : String(e.message));
  process.exit(1);
});
server.listen(OPTS.port, '127.0.0.1', () => {
  console.log(`session-orchestrator on ${URL_BASE}  (${counts(snapshot)})`);
});
