import { createHash } from 'node:crypto';
import { kindOf, programName } from './activity.mjs';
import { SYSTEM, output, ownerByStarter, readStarters } from './processes.mjs';

const GRACE_MS = 5000;
const CHECK_MS = 250;
const CACHE_MS = 12000;
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const PARTS = { tests: 'test run', install: 'package install', check: 'code check', build: 'build', dev: 'dev server', video: 'video job', browser: 'test browser', remote: 'Mergestorm job' };
const SHARED_TOOLS = /^(?:adb|tmux.*|screen|watchman|dockerd|containerd|colima|limactl|qemu-.*|ollama|postgres|mysqld|mariadbd|redis-server|mongod|gpg-agent|ssh-agent|caffeinate)$/i;
const SHARED_DAEMON = /\bGradleDaemon\b|\bKotlinCompileDaemon\b|\bbazel\(|\bnailgun\b/;
const AGENT = /(?:^|\/)(?:claude|codex)(?:\s|$)/;
const APP = /^\/Applications\/.+?\.app\/Contents\/MacOS\//;
const PACKAGE_RUNNER = /^(?:npm|npx|pnpm|yarn|bun)\s/;
const SUPERVISOR = /(?:^|\/)(?:systemd|launchd|init)(?:\s|$)/;
const LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]{8}\s+\d{4})\s+(.*)$/;

export function parseTree(text) {
  const out = new Map();
  for (const line of text.split('\n')) {
    const m = LINE.exec(line);
    if (m) out.set(Number(m[1]), { pid: Number(m[1]), parent: Number(m[2]), user: Number(m[3]), started: m[4], command: m[5] });
  }
  return out;
}

const readTree = async () => parseTree(await output('ps', ['-A', '-ww', '-o', 'pid=,ppid=,uid=,lstart=,command=']));

export const identity = (process) => process.pid + '@' + process.started;

export function findLeftovers({ processes, starters, live, running, desktop, user, self, now, reapers = new Set() }) {
  const sessions = [...live.values()];
  const byCli = new Map([...desktop.values()].map((r) => [r.cli, r]));
  const hosts = new Map([...byCli].map(([cli, r]) => [cli, r.local]));
  const children = new Map();
  for (const p of processes.values()) children.set(p.parent, [...(children.get(p.parent) ?? []), p]);

  const starterOf = (p) => starters.get(identity(p)) ?? { uuid: '', local: '', keep: false };
  const ownerOf = (p) => ownerByStarter(starterOf(p), sessions, hosts);
  const untouchable = (p) => p.user !== user || p.pid === self || running.has(p.pid) || starterOf(p).keep
    || SHARED_TOOLS.test(programName(p.command)) || SHARED_DAEMON.test(p.command) || AGENT.test(p.command) || (APP.test(p.command) && kindOf(p.command) !== 'browser');
  const isTop = (pid) => pid <= 1 || reapers.has(pid) || SUPERVISOR.test(processes.get(pid)?.command ?? '');

  const rootOf = (start) => {
    const owner = ownerOf(start);
    let root = start;
    for (let pid = start.parent; !isTop(pid);) {
      const p = processes.get(pid);
      if (!p || untouchable(p)) return null;
      if (ownerOf(p) === owner) root = p;
      else if (!PACKAGE_RUNNER.test(p.command)) return null;
      pid = p.parent;
    }
    return root;
  };
  const treeOf = (root) => {
    const tree = [root];
    for (let i = 0; i < tree.length; i++) tree.push(...(children.get(tree[i].pid) ?? []));
    return tree;
  };

  const roots = new Map();
  for (const p of processes.values()) {
    if (!ownerOf(p) || untouchable(p) || (SYSTEM.test(p.command) && !kindOf(p.command))) continue;
    const root = rootOf(p);
    if (root) roots.set(root.pid, root);
  }
  const out = new Array();
  for (const root of roots.values()) {
    const owner = ownerOf(root);
    const tree = treeOf(root);
    if (tree.some((p) => untouchable(p) || (ownerOf(p) && ownerOf(p) !== owner))) continue;
    const session = live.get(owner);
    const record = desktop.get(session?.local || owner) ?? byCli.get(owner);
    out.push({
      id: identity(root),
      owner,
      title: String(record?.title ?? ''),
      cli: record?.cli ?? '',
      running: Boolean(session),
      archived: Boolean(record?.archived) && !session && desktop.available === true,
      kinds: [...new Set(tree.map((p) => kindOf(p.command)).filter(Boolean))],
      program: programName(root.command),
      age: Math.max(0, now - Date.parse(root.started)),
      processes: tree.map((p) => ({ pid: p.pid, started: p.started })),
    });
  }
  return out;
}

const SOURCES = {
  readTree,
  readStarters,
  user: process.getuid?.() ?? -1,
  self: process.pid,
  clock: () => Date.now(),
  signal: (pid, name) => process.kill(pid, name),
  pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  reapers: new Set(),
};

export function leftoverTools(overrides = {}) {
  const source = { ...SOURCES, ...overrides };
  let starters = new Map();
  let detached = new Map();

  async function read({ live, running, desktop }) {
    const processes = await source.readTree();
    const known = new Map();
    const unknown = new Array();
    for (const p of processes.values()) {
      const starter = starters.get(identity(p));
      if (starter) known.set(identity(p), starter);
      else if (p.user === source.user) unknown.push(p);
    }
    const found = unknown.length ? await source.readStarters(unknown.map((p) => p.pid)) : new Map();
    for (const p of unknown) {
      const starter = found.get(p.pid);
      if (starter) known.set(identity(p), starter);
    }
    const seen = starters;
    starters = known;
    const now = source.clock();
    const list = findLeftovers({ processes, starters, live, running, desktop, user: source.user, self: source.self, now, reapers: source.reapers });
    const next = new Map();
    for (const leftover of list) {
      const since = detached.get(leftover.id) ?? (seen.has(leftover.id) ? now : now - leftover.age);
      leftover.age = now - since;
      for (const p of leftover.processes) next.set(identity(p), since);
    }
    detached = next;
    return list;
  }

  async function stop(leftovers) {
    const alive = async () => {
      const processes = await source.readTree();
      return leftovers.flatMap((l) => l.processes).filter((p) => processes.get(p.pid)?.started === p.started);
    };
    const signal = (list, name) => {
      for (const { pid } of list) {
        try {
          source.signal(pid, name);
        } catch {}
      }
    };
    let left = await alive();
    signal(left, 'SIGTERM');
    const giveUp = source.clock() + GRACE_MS;
    while (left.length && source.clock() < giveUp) {
      await source.pause(CHECK_MS);
      left = await alive();
    }
    if (left.length) signal(left, 'SIGKILL');
  }

  return { read, stop };
}

export function ageText(ms) {
  if (ms < HOUR) return Math.max(1, Math.round(ms / MINUTE)) + ' min';
  if (ms < 2 * DAY) return Math.round(ms / HOUR) + ' h';
  return Math.round(ms / DAY) + ' days';
}

export function stoppable(leftovers) {
  const byOwner = new Map();
  for (const l of leftovers) if (!l.running || l.age >= HOUR) byOwner.set(l.owner, [...(byOwner.get(l.owner) ?? []), l]);
  return new Map([...byOwner].map(([owner, list]) => {
    const names = new Set(list.flatMap((l) => (l.kinds.length ? l.kinds.map((kind) => PARTS[kind]) : [l.program])));
    return [owner, {
      id: createHash('sha1').update(list.map((l) => l.id).sort().join()).digest('hex').slice(0, 16),
      text: [...names, ageText(Math.max(...list.map((l) => l.age)))].join(', '),
      list,
    }];
  }));
}

export function leftoverCache({ read, clock = () => Date.now() }) {
  let list = new Array();
  let at = -Infinity;
  let reading = false;
  async function refresh() {
    reading = true;
    try {
      list = await read();
      at = clock();
      return list;
    } finally {
      reading = false;
    }
  }
  return {
    refresh,
    recent() {
      if (!reading && clock() - at >= CACHE_MS) refresh().catch(() => {});
      return list;
    },
  };
}

export function archiveCleaner({ read, stop, log }) {
  let before = new Set();
  return async function sweep() {
    const archived = (await read()).filter((l) => l.archived);
    const due = archived.filter((l) => before.has(l.id));
    before = new Set(archived.map((l) => l.id));
    if (!due.length) return due;
    await stop(due);
    for (const l of due) log(`stopped ${l.kinds.join(' and ') || l.program} (${l.processes.length} processes) of the archived session ${JSON.stringify(l.title)}`);
    return due;
  };
}
