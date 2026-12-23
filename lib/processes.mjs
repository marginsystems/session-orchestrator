import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { cpus, homedir, totalmem } from 'node:os';
import { kindOf, programName } from './activity.mjs';

const FRESH_MS = 3000;
const GAP_SECONDS = 20;
const TIMEOUT_MS = 20000;
const MAX_OUTPUT = 64 * 1024 * 1024;
const COMMAND_CHARS = 600;
const PLACE_TRIES = 3;
const MEMORY_MS = 30000;
const BUSY_PERCENT = 10;
const BLEND = 0.5;
const HEAVY_ON = 0.07;
const HEAVY_OFF = 0.05;
const DISK_FULL_SPEED = 500 * 1024 * 1024;
export const SYSTEM = /^\/(?:System|sbin|usr\/libexec|usr\/sbin|Library|Applications)\//;
const SHARED = 'shared:';

const RUSAGE_BYTES = 160;
const RUSAGE_FOOTPRINT = 72;
const RUSAGE_READ = 144;
const RUSAGE_WRITTEN = 152;
const RUSAGE_SCRIPT = `ObjC.import('Foundation');
ObjC.bindFunction('proc_pid_rusage', ['int', ['int', 'int', 'void *']]);
function run(pids) {
  return pids.map((pid) => {
    const data = $.NSMutableData.dataWithLength(${RUSAGE_BYTES});
    return $.proc_pid_rusage(Number(pid), 2, data.mutableBytes) ? '' : pid + ' ' + data.base64EncodedStringWithOptions(0).js;
  }).join('\\n');
}`;

export const output = (command, args) => new Promise((resolve) => {
  execFile(command, args, { timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT, env: { ...process.env, LC_ALL: 'C' } }, (error, stdout) => resolve(String(stdout ?? '')));
});

function seconds(clock) {
  const [days, rest] = clock.includes('-') ? clock.split('-') : ['0', clock];
  return rest.split(':').reduce((sum, part) => sum * 60 + Number(part), 0) + Number(days) * 86400;
}

export function parseProcesses(text) {
  const out = new Map();
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    out.set(pid, { pid, parent: Number(m[2]), user: Number(m[3]), percent: Number(m[4]), memory: Number(m[5]) * 1024, used: seconds(m[6]), name: m[7].trim() });
  }
  return out;
}

export function ownersByTree(processes, roots) {
  const owners = new Map();
  for (const start of processes.keys()) {
    const path = new Array();
    let owner = '';
    for (let pid = start; !path.includes(pid); ) {
      const known = owners.get(pid) ?? roots.get(pid);
      if (known !== undefined) owner = known;
      path.push(pid);
      const next = processes.get(pid);
      if (known !== undefined || !next) break;
      pid = next.parent;
    }
    for (const pid of path) if (!owners.has(pid)) owners.set(pid, owner);
  }
  return owners;
}

export function ownerByFolder(cwd, sessions, home = homedir()) {
  let best = '';
  let uuids = new Array();
  for (const session of sessions) {
    const folder = session.cwd;
    if (!folder || folder === '/' || folder === home || (cwd !== folder && !cwd.startsWith(folder + '/'))) continue;
    if (folder.length > best.length) {
      best = folder;
      uuids = [session.uuid];
    } else if (folder === best) uuids.push(session.uuid);
  }
  if (!uuids.length) return '';
  return uuids.length === 1 ? uuids[0] : SHARED + best;
}

export function starterOf(environment) {
  const value = (name) => new RegExp('(?:^|[\\s\\0])' + name + '=([\\w-]+)').exec(environment)?.[1] ?? '';
  return { uuid: value('CLAUDE_CODE_SESSION_ID'), local: value('CLAUDE_CODE_HOST_SESSION_ID'), keep: value('SESSION_ORCHESTRATOR_KEEP') !== '' };
}

export function ownerByStarter({ uuid, local }, sessions, hosts = new Map()) {
  const running = sessions.find((s) => (local && s.local === local) || (uuid && s.uuid === uuid));
  return running?.uuid ?? (local || (hosts.get(uuid) ?? uuid));
}

export const sharedFolder = (owner) => (owner.startsWith(SHARED) ? owner.slice(SHARED.length) : '');

export function cpuPercent(process, before, elapsed) {
  if (!before) return process.percent;
  const earlier = before.get(process.pid);
  const spent = earlier && earlier.used <= process.used ? process.used - earlier.used : process.used;
  return (spent / elapsed) * 100;
}

export function kindsByTree(processes, owners, roots, classify) {
  const kinds = new Map();
  const find = (pid) => {
    const known = kinds.get(pid);
    if (known !== undefined) return known;
    kinds.set(pid, '');
    const process = processes.get(pid);
    if (!process || roots.has(pid)) return '';
    const above = owners.get(process.parent) === owners.get(pid) ? find(process.parent) : '';
    const kind = above || classify(process);
    kinds.set(pid, kind);
    return kind;
  };
  for (const pid of processes.keys()) if (owners.get(pid)) find(pid);
  return kinds;
}

const readProcesses = () => output('ps', ['-A', '-o', 'pid=,ppid=,uid=,pcpu=,rss=,time=,ucomm=']);

async function readCommands(pids) {
  const commands = new Map();
  for (const line of (await output('ps', ['-ww', '-o', 'pid=,command=', '-p', pids.join(',')])).split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m) commands.set(Number(m[1]), m[2].slice(0, COMMAND_CHARS));
  }
  return commands;
}

async function readFolders(pids) {
  const folders = new Map();
  if (!pids.length) return folders;
  let pid = 0;
  for (const line of (await output('lsof', ['-b', '-w', '-a', '-d', 'cwd', '-p', pids.join(','), '-Fpn'])).split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n')) folders.set(pid, line.slice(1));
  }
  return folders;
}

export async function readStarters(pids) {
  const environments = new Map();
  if (process.platform === 'linux') {
    await Promise.all(pids.map(async (pid) => environments.set(pid, await readFile(`/proc/${pid}/environ`, 'utf8').catch(() => ''))));
  } else if (pids.length) {
    let pid = 0;
    for (const line of (await output('ps', ['-E', '-ww', '-o', 'pid=,command=', '-p', pids.join(',')])).split('\n')) {
      const start = Number(/^\s*(\d+)\s/.exec(line)?.[1]);
      if (pids.includes(start) && !environments.has(start)) pid = start;
      environments.set(pid, (environments.get(pid) ?? '') + '\n' + line);
    }
  }
  return new Map([...environments].map(([pid, environment]) => [pid, starterOf(environment)]));
}

async function readUsage(pids) {
  const usage = new Map();
  if (!pids.length) return usage;
  for (const line of (await output('osascript', ['-l', 'JavaScript', '-e', RUSAGE_SCRIPT, ...pids.map(String)])).split('\n')) {
    const [pid, encoded] = line.trim().split(' ');
    const bytes = Buffer.from(encoded ?? '', 'base64');
    if (bytes.length !== RUSAGE_BYTES) continue;
    const at = (offset) => Number(bytes.readBigUInt64LE(offset));
    usage.set(Number(pid), { memory: at(RUSAGE_FOOTPRINT), disk: at(RUSAGE_READ) + at(RUSAGE_WRITTEN) });
  }
  return usage;
}

const MACHINE = { cores: cpus().length, memory: totalmem() };
const SOURCES = { readProcesses, readCommands, readFolders, readStarters, readUsage, clock: () => Date.now(), user: process.getuid?.() ?? -1, self: process.pid, machine: MACHINE, hasUsage: process.platform === 'darwin' };

const emptyGroup = () => ({ cpu: 0, memory: 0, disk: 0, processes: 0, kinds: new Array(), program: '', weight: 0, heavy: false });

export function loadReader(overrides = {}) {
  const source = { ...SOURCES, ...overrides };
  const facts = new Map();
  const standing = new Map();
  const counters = new Map();
  let rates = new Map();
  let before = { at: -Infinity, processes: parseProcesses('') };
  let countedAt = 0;
  let counting = false;
  let placing = false;
  let placed = false;
  let last = { at: 0, groups: new Map([['', emptyGroup()]]), machine: source.machine, disk: false, ready: false };
  let taking = false;
  let running = Promise.resolve(last);
  let counted = 0;

  const factOf = (process) => {
    const known = facts.get(process.pid);
    const same = known !== undefined && known.used <= process.used;
    if (known && same && known.name === process.name) {
      known.used = process.used;
      return known;
    }
    const fact = { pid: process.pid, name: process.name, used: process.used, command: '', kind: '', folder: '', starter: { uuid: '', local: '', keep: false }, placed: false, tries: 0, owner: known && same ? known.owner : '' };
    facts.set(process.pid, fact);
    return fact;
  };

  const forget = (processes) => {
    for (const cache of [facts, counters]) for (const pid of cache.keys()) if (!processes.has(pid)) cache.delete(pid);
  };

  async function learn(list) {
    const unknown = list.filter((fact) => !fact.command);
    if (!unknown.length) return;
    const commands = await source.readCommands(unknown.map((fact) => fact.pid));
    for (const fact of unknown) {
      fact.command = commands.get(fact.pid) ?? '';
      fact.kind = kindOf(fact.command);
    }
  }

  async function place(loose, mine) {
    if (placing) return;
    placing = true;
    try {
      await learn(loose);
      const lost = loose.filter((fact) => fact.command && !fact.placed && !mine.has(fact.owner) && (fact.kind || !SYSTEM.test(fact.command)));
      const pids = lost.map((fact) => fact.pid);
      const [folders, starters] = pids.length ? await Promise.all([source.readFolders(pids), source.readStarters(pids)]) : [new Map(), new Map()];
      for (const fact of lost) {
        fact.folder = folders.get(fact.pid) ?? '';
        fact.starter = starters.get(fact.pid) ?? fact.starter;
        fact.placed = Boolean(fact.folder && starters.has(fact.pid)) || ++fact.tries >= PLACE_TRIES;
      }
      placed = true;
    } finally {
      placing = false;
    }
  }

  async function ownersOf(processes, sessions, roots, hosts) {
    const mine = new Set(sessions.map((s) => s.uuid));
    const extra = new Map([...roots, [source.self, '']]);
    const byTree = ownersByTree(processes, extra);
    const inside = new Array(), loose = new Array();
    for (const p of processes.values()) {
      const owner = byTree.get(p.pid);
      if (owner) {
        const fact = factOf(p);
        fact.owner = owner;
        inside.push(fact);
      } else if (p.pid !== source.self && p.parent !== source.self && p.user === source.user) loose.push(factOf(p));
    }
    for (const fact of loose) {
      const owner = mine.has(fact.owner) ? fact.owner : ownerByStarter(fact.starter, sessions, hosts) || ownerByFolder(fact.folder, sessions);
      if (owner) extra.set(fact.pid, owner);
    }
    void place(loose, mine);
    await learn(inside);
    return ownersByTree(processes, extra);
  }

  async function count(pids) {
    if (!source.hasUsage || counting) return;
    counting = true;
    try {
      const found = await source.readUsage(pids);
      const now = source.clock();
      const elapsed = (now - countedAt) / 1000;
      const next = new Map();
      for (const [pid, { memory, disk }] of found) {
        const earlier = counters.get(pid);
        if (earlier && countedAt && elapsed <= GAP_SECONDS) next.set(pid, Math.max(0, disk - earlier.disk) * 1000 / (now - earlier.at));
        counters.set(pid, { memory, disk, at: now });
      }
      counted = countedAt && elapsed <= GAP_SECONDS ? counted + 1 : 0;
      rates = next;
      countedAt = now;
    } finally {
      counting = false;
    }
  }

  function weigh(groups) {
    for (const [owner, group] of groups) {
      const share = group.cpu / (source.machine.cores * 100) + group.memory / source.machine.memory + Math.min(1, group.disk / DISK_FULL_SPEED);
      const earlier = standing.get(owner);
      group.weight = earlier ? earlier.weight * (1 - BLEND) + share * BLEND : share;
      group.heavy = group.weight >= (earlier && earlier.heavy ? HEAVY_OFF : HEAVY_ON);
      standing.set(owner, { weight: group.weight, heavy: group.heavy });
    }
    for (const owner of standing.keys()) if (!groups.has(owner)) standing.delete(owner);
  }

  async function take(sessions, hosts) {
    const at = source.clock();
    const processes = parseProcesses(await source.readProcesses());
    if (!processes.size) return last;
    const elapsed = (at - before.at) / 1000;
    const earlier = elapsed > 0 && elapsed <= GAP_SECONDS ? before.processes : null;
    if (!earlier) standing.clear();
    const roots = new Map(sessions.map((s) => [s.pid, s.uuid]));
    forget(processes);
    const owners = await ownersOf(processes, sessions, roots, hosts);
    const kinds = kindsByTree(processes, owners, roots, (process) => factOf(process).kind);
    const groups = new Map(sessions.map((s) => [s.uuid, emptyGroup()]));
    const spent = new Map();
    const busiest = new Map();
    const due = new Array();
    for (const p of processes.values()) {
      const owner = owners.get(p.pid);
      if (!owner) continue;
      const group = groups.get(owner) ?? emptyGroup();
      groups.set(owner, group);
      const cpu = Math.min(cpuPercent(p, earlier, elapsed), source.machine.cores * 100);
      const kind = kinds.get(p.pid) ?? '';
      group.cpu += cpu;
      const usage = counters.get(p.pid);
      group.memory += usage?.memory ?? p.memory;
      group.disk += rates.get(p.pid) ?? 0;
      group.processes++;
      if (kind) spent.set(owner + ' ' + kind, (spent.get(owner + ' ' + kind) ?? 0) + cpu);
      else if (!roots.has(p.pid) && cpu >= BUSY_PERCENT && cpu > (busiest.get(owner) ?? 0)) {
        busiest.set(owner, cpu);
        group.program = programName(factOf(p).command || p.name);
      }
      if (cpu > 0 || !usage || at - usage.at >= MEMORY_MS) due.push(p.pid);
    }
    for (const [key] of [...spent].sort((a, b) => b[1] - a[1])) {
      const cut = key.lastIndexOf(' ');
      groups.get(key.slice(0, cut))?.kinds.push(key.slice(cut + 1));
    }
    weigh(groups);
    before = { at, processes };
    void count(due);
    last = { at, groups, machine: source.machine, disk: counted > 0, ready: Boolean(earlier) && placed && (counted > 0 || !source.hasUsage) };
    return last;
  }

  return function read(sessions, hosts = new Map()) {
    if (taking || (last.at && source.clock() - last.at < FRESH_MS)) return running;
    taking = true;
    running = take(sessions, hosts).finally(() => { taking = false; });
    return running;
  };
}
