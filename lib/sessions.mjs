import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, basename, resolve as resolvePath } from 'node:path';

export const DATA_DIR = join(homedir(), '.session-orchestrator');
export const PROJECTS = join(homedir(), '.claude', 'projects');
const DESKTOP_SESSIONS = join(homedir(), 'Library', 'Application Support', 'Claude', 'claude-code-sessions');
const TAIL_BYTES = 400 * 1024;

export function readRange(path, start, length) {
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(length);
    const n = readSync(fd, buf, 0, length, start);
    return buf.toString('utf8', 0, n);
  } finally {
    closeSync(fd);
  }
}

export function readTail(path, size, bytes = TAIL_BYTES) {
  const start = Math.max(0, size - bytes);
  let text = readRange(path, start, size - start);
  if (start > 0) {
    const nl = text.indexOf('\n');
    text = nl >= 0 ? text.slice(nl + 1) : '';
  }
  return text;
}

const desktopCache = new Map();

function desktopRecord(p, account, scope, mtimeMs) {
  const hit = desktopCache.get(p);
  if (hit && hit.mtimeMs === mtimeMs) return hit;
  let rec;
  try {
    const j = JSON.parse(readFileSync(p, 'utf8'));
    rec = { mtimeMs, local: j.sessionId, cli: j.cliSessionId, cwd: typeof j.cwd === 'string' ? j.cwd : '', title: j.title, archived: j.isArchived === true, account, scope, last: Number(j.lastActivityAt) || 0, mode: typeof j.permissionMode === 'string' ? j.permissionMode : '', routine: typeof j.scheduledTaskId === 'string' && j.scheduledTaskId !== '' };
  } catch {
    rec = { mtimeMs };
  }
  desktopCache.set(p, rec);
  return rec;
}

function activeAccount(records) {
  let account = '', newest = -1;
  for (const rec of records) if (rec.last > newest) { newest = rec.last; account = rec.account; }
  return account;
}

export function openRecords(desktop) {
  const account = activeAccount(desktop.values());
  return [...desktop.values()].filter((rec) => rec.account === account && !rec.archived);
}

export function desktopSessions(folder = DESKTOP_SESSIONS) {
  const out = Object.assign(new Map(), { available: false });
  const found = new Array();
  let level1;
  try {
    level1 = readdirSync(folder);
  } catch {
    return out;
  }
  let complete = true;
  for (const a of level1) {
    let level2;
    try {
      level2 = readdirSync(join(folder, a));
    } catch {
      complete = false;
      continue;
    }
    for (const b of level2) {
      let files;
      try {
        files = readdirSync(join(folder, a, b));
      } catch {
        complete = false;
        continue;
      }
      for (const f of files) {
        if (!f.startsWith('local_') || !f.endsWith('.json')) continue;
        const p = join(folder, a, b, f);
        let st;
        try {
          st = statSync(p);
        } catch {
          complete = false;
          continue;
        }
        const rec = desktopRecord(p, a, a + '/' + b, st.mtimeMs);
        if (rec.local && rec.cli) found.push(rec);
      }
    }
  }
  const account = activeAccount(found);
  for (const rec of [...found.filter((r) => r.account !== account), ...found.filter((r) => r.account === account)]) out.set(rec.local, rec);
  out.available = complete;
  return out;
}

const SCRATCH = 'scratch-workspaces';

export function roomRoot(cwd) {
  const scratch = cwd.indexOf('/' + SCRATCH + '/');
  if (scratch >= 0) return cwd.slice(0, scratch + SCRATCH.length + 1);
  const m = /^(.*?)\/\.(?:claude|codex)\/worktrees\//.exec(cwd);
  return m && m[1] ? m[1] : cwd.replace(/\/+$/, '') || '/';
}

const REMOTE_RE = /\[remote "origin"\][^[]*?\burl\s*=\s*(\S+)/;
const repoNames = new Map();

export function repoName(root) {
  if (repoNames.has(root)) return repoNames.get(root);
  let name = '';
  try {
    let gitDir = join(root, '.git');
    if (statSync(gitDir).isFile()) {
      const dir = resolvePath(root, readFileSync(gitDir, 'utf8').replace(/^gitdir:\s*/, '').trim());
      let common = '';
      try {
        common = readFileSync(join(dir, 'commondir'), 'utf8').trim();
      } catch {}
      gitDir = common ? resolvePath(dir, common) : dir;
    }
    const m = REMOTE_RE.exec(readFileSync(join(gitDir, 'config'), 'utf8'));
    if (m) name = basename(m[1].replace(/\/+$/, '')).replace(/\.git$/, '');
  } catch {}
  repoNames.set(root, name);
  return name;
}

export function roomLabel(root) {
  if (root === homedir()) return 'home';
  if (basename(root) === SCRATCH) return 'No folder';
  return repoName(root) || basename(root) || '/';
}

export const roomId = (root) => 'r' + createHash('sha1').update(root).digest('hex').slice(0, 6);
