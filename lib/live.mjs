import { readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const LIVE_DIR = join(homedir(), '.claude', 'sessions');
const STATUSES = ['busy', 'waiting', 'idle'];
const STATUS_LINE = /^[\s`*_>]*STATUS:[\s`*_]*([a-z][a-z-]*)[\s`*_]*(?:[\u2010-\u2015:-]+\s*)?(.*?)[\s`*_]*$/i;

const isRunning = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e instanceof Error && 'code' in e && e.code === 'EPERM';
  }
};

const text = (v) => (typeof v === 'string' ? v : '');

function sessionFiles(dir, running) {
  const out = new Array();
  let files;
  try {
    files = readdirSync(dir);
  } catch {
    return out;
  }
  for (const f of files) {
    if (!/^\d+\.json$/.test(f)) continue;
    try {
      const j = JSON.parse(readFileSync(join(dir, f), 'utf8'));
      if (j && text(j.sessionId) && Number.isInteger(j.pid) && running(j.pid)) out.push(j);
    } catch {}
  }
  return out;
}

export const sessionPids = (dir = LIVE_DIR, running = isRunning) => new Set(sessionFiles(dir, running).map((j) => Number(j.pid)));

export function liveSessions(dir = LIVE_DIR, running = isRunning) {
  const out = new Map();
  for (const j of sessionFiles(dir, running)) {
    if (text(j.entrypoint).startsWith('sdk-')) continue;
    const bridge = text(j.bridgeSessionId);
    out.set(j.sessionId, {
      uuid: j.sessionId,
      pid: j.pid,
      local: text(j.hostSessionId),
      name: text(j.name),
      cwd: text(j.cwd),
      status: STATUSES.includes(j.status) ? j.status : '',
      waitingFor: text(j.waitingFor),
      since: Number(j.statusUpdatedAt) || 0,
      link: /^session_\w+$/.test(bridge) ? 'https://claude.ai/code/' + bridge : '',
    });
  }
  return out;
}

export function closingStatus(message) {
  const lines = text(message).trimEnd().split('\n');
  const m = STATUS_LINE.exec(lines[lines.length - 1]);
  if (!m) return null;
  return { state: m[1].toLowerCase(), line: m[2], body: lines.slice(0, -1).join('\n').trim() };
}

export const needsYou = (live, closing) => live.status === 'waiting' || (['idle', 'stopped'].includes(live.status) && closing?.state === 'needs-you');
