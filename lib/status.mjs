import { ago } from './slack-text.mjs';

const ROWS = 25;
const LINE_CHARS = 200;
const GROUPS = [
  { name: 'NEEDS_YOU', belongs: (s) => s.needsYou },
  { name: 'STOPPED', belongs: (s) => s.state === 'stopped' },
  { name: 'WAITING', belongs: (s) => s.state === 'waiting' },
];

const line = (text) => text.replace(/\s+/g, ' ').trim().slice(0, LINE_CHARS);

export function statusRow(session, now) {
  const notes = [session.approval ? 'needs an approval' : '', session.stopped ? 'not running' : '', session.since ? ago(session.since, now) : ''].filter(Boolean).join(', ');
  return ['ROW: ' + JSON.stringify(session.title), JSON.stringify(session.project), JSON.stringify(session.local || session.uuid), notes || '-', JSON.stringify(line(session.line))].join(' | ');
}

export function statusText(sessions, now = Date.now()) {
  const out = ['OPEN: ' + sessions.length];
  const listed = new Set();
  for (const { name, belongs } of GROUPS) {
    const found = sessions.filter((s) => !listed.has(s) && belongs(s));
    for (const session of found) listed.add(session);
    out.push(`${name}: ${found.length}`, ...found.slice(0, ROWS).map((s) => statusRow(s, now)));
    if (found.length > ROWS) out.push('MORE: ' + (found.length - ROWS));
  }
  const rest = sessions.filter((s) => !listed.has(s));
  const count = (state) => rest.filter((s) => s.state === state).length;
  out.push('WORKING: ' + count('working'), 'DONE: ' + count('done'), 'IDLE: ' + (rest.length - count('working') - count('done')));
  return out.join('\n');
}
