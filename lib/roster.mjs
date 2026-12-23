import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { closingStatus, liveSessions, needsYou } from './live.mjs';
import { PROJECTS, desktopSessions, openRecords, readTail, roomId, roomLabel, roomRoot } from './sessions.mjs';
import { priorityRank } from './settings.mjs';

const SHORT_TAIL_BYTES = 48 * 1024;
const paths = new Map();
const closings = new Map();

function transcriptOf(live, projects) {
  const file = live.uuid + '.jsonl';
  const key = join(projects, file);
  const known = paths.get(key);
  if (known) return known;
  let dirs = new Array();
  try {
    dirs = readdirSync(projects);
  } catch {}
  for (const d of [live.cwd.replace(/[^A-Za-z0-9]/g, '-'), ...dirs]) {
    const p = join(projects, d, file);
    try {
      if (!statSync(p).isFile()) continue;
      paths.set(key, p);
      return p;
    } catch {}
  }
  return '';
}

function lastReply(tail) {
  let reply = { text: '', at: 0 };
  for (const line of tail.split('\n')) {
    if (!line.startsWith('{')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (o.type !== 'assistant' || o.isSidechain || !Array.isArray(o.message?.content)) continue;
    const text = o.message.content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n').trim();
    if (text) reply = { text, at: Date.parse(o.timestamp) || 0 };
  }
  return reply;
}

function closingOf(live, projects) {
  const path = transcriptOf(live, projects);
  if (!path) return { text: '', at: 0 };
  let st;
  try {
    st = statSync(path);
  } catch {
    return { text: '', at: 0 };
  }
  const key = st.mtimeMs + ':' + st.size;
  const hit = closings.get(path);
  if (hit && hit.key === key) return hit.value;
  const short = lastReply(readTail(path, st.size, SHORT_TAIL_BYTES));
  const value = short.text ? short : lastReply(readTail(path, st.size));
  closings.set(path, { key, value });
  return value;
}

function notRunning(live, desktop) {
  const running = new Set([...live.values()].map((s) => s.local));
  return openRecords(desktop)
    .filter((rec) => !rec.routine && !live.has(rec.cli) && !running.has(rec.local))
    .map((rec) => ({ uuid: rec.cli, local: rec.local, name: '', cwd: rec.cwd, status: 'stopped', waitingFor: '', since: 0, link: '' }));
}

const CUT_SHORT = ['waiting', 'working'];

export function roster({ settings, live = liveSessions(), desktop = desktopSessions(), projects = PROJECTS }) {
  const byCli = new Map([...desktop.values()].map((r) => [r.cli, r]));
  const onAir = new Set(settings.onAir);
  const out = new Array();
  for (const session of [...live.values(), ...notRunning(live, desktop)]) {
    const rec = desktop.get(session.local) || byCli.get(session.uuid);
    if (rec?.archived) continue;
    const root = roomRoot(session.cwd);
    const id = roomId(root);
    const busy = session.status === 'busy';
    const reply = busy ? { text: '', at: 0 } : closingOf(session, projects);
    const closing = closingStatus(reply.text);
    const approval = session.status === 'waiting';
    const stopped = session.status === 'stopped';
    const said = closing?.state || 'idle';
    out.push({
      uuid: session.uuid,
      local: session.local,
      title: String(rec?.title || session.name || 'Untitled session'),
      name: session.name,
      project: roomLabel(root),
      rank: priorityRank({ id, root }, settings.order),
      offAir: settings.streamer && !onAir.has(id),
      mode: rec?.mode || '',
      state: busy ? 'working' : approval ? 'approval' : stopped && CUT_SHORT.includes(said) ? 'stopped' : said,
      needsYou: needsYou(session, closing),
      approval,
      stopped,
      line: approval ? session.waitingFor : closing?.line || '',
      body: closing ? closing.body : reply.text,
      since: approval || busy ? session.since : reply.at,
      link: session.link,
    });
  }
  return out.sort((a, b) => (a.rank === b.rank ? 0 : a.rank < b.rank ? -1 : 1) || a.project.localeCompare(b.project) || a.since - b.since);
}
