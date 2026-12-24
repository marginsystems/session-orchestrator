import { createHash } from 'node:crypto';
import { kindLabel } from './activity.mjs';
import { stoppable } from './leftovers.mjs';
import { sharedFolder } from './processes.mjs';
import { roomId, roomLabel, roomRoot } from './sessions.mjs';

const MAX_LABELS = 3;
const MB = 1024 * 1024;
const GB = 1024 * MB;
const STATE_LABELS = { busy: 'Thinking', waiting: 'Waiting for approval', idle: 'Idle' };
const HIDDEN = 'Name hidden';
const LEFT_OVER = 'Left over';
const REMOTE = 'remote';
const ALSO_REMOTE = 'Also on a Mergestorm machine';

const idOf = (key) => createHash('sha1').update(key).digest('hex').slice(0, 8);
const round = (value, digits) => Math.round(value * 10 ** digits) / 10 ** digits;

function doingOf(group, otherwise) {
  const here = group.kinds.filter((kind) => kind !== REMOTE).slice(0, MAX_LABELS).map(kindLabel);
  if (group.kinds.includes(REMOTE)) return here.length ? [...here.map((label) => label + ' here'), ALSO_REMOTE] : [kindLabel(REMOTE)];
  if (here.length) return here;
  return [group.program ? 'Running ' + group.program : otherwise];
}

export function loadView({ reading, live, desktop, seats, settings, anonymize, sections = new Map(), leftovers = new Array() }) {
  const stops = stoppable(leftovers);
  const onAir = new Set(settings.onAir);
  const byCli = new Map([...desktop.values()].map((r) => [r.cli, r]));
  const sessions = [...reading.groups].filter(([owner]) => owner).map(([owner, group]) => {
    const folder = sharedFolder(owner);
    const session = live.get(owner);
    const record = desktop.get(session?.local || owner) ?? byCli.get(owner);
    const seat = seats.get(owner) ?? seats.get(record?.cli ?? '');
    const leftOver = Boolean(record) && !session;
    const root = roomRoot(folder || session?.cwd || record?.cwd || '/');
    const stop = stops.get(owner);
    const offAir = settings.streamer && !onAir.has(seat?.room ?? roomId(root));
    const sharing = folder ? [...live.values()].filter((s) => s.cwd === folder).length : 0;
    const name = folder ? `Shared by ${sharing} sessions` : (!anonymize && String(record?.title || session?.name || '')) || seat?.name || 'Session';
    const section = anonymize ? '' : sections.get(record?.local ?? '') ?? '';
    const project = section || (seat?.label ?? (anonymize || root === '/' ? '' : roomLabel(root)));
    return {
      id: seat?.id ?? (folder ? 's' : 'a') + idOf(owner),
      name: offAir ? project || 'Session' : name,
      project: offAir ? '' : project,
      offAir,
      cpu: round(group.cpu, 1),
      memory: Math.round(group.memory),
      disk: reading.disk ? Math.round(group.disk) : null,
      processes: group.processes,
      doing: offAir ? [HIDDEN] : leftOver && stop ? [record?.archived ? 'Archived' : 'Closed'] : [...(leftOver ? [LEFT_OVER] : []), ...doingOf(group, session ? STATE_LABELS[session.status] ?? STATE_LABELS.idle : 'Background processes')],
      left: stop && !offAir ? { id: stop.id, text: stop.text } : null,
      heavy: group.heavy,
      weight: round(group.weight, 4),
    };
  });
  sessions.sort((a, b) => Number(b.heavy) - Number(a.heavy) || b.weight - a.weight || a.id.localeCompare(b.id));
  const total = (key) => sessions.reduce((sum, s) => sum + (s[key] ?? 0), 0);
  return {
    at: reading.at,
    ready: reading.ready,
    machine: reading.machine,
    total: { cpu: round(total('cpu'), 1), memory: total('memory'), disk: reading.disk ? total('disk') : null },
    sessions,
  };
}

export const sizeText = (bytes) => (bytes >= GB ? (bytes / GB).toFixed(1) + ' GB' : Math.round(bytes / MB) + ' MB');
const diskText = (bytes) => (bytes === null ? 'disk unknown' : 'disk ' + (bytes >= MB / 10 ? (bytes / MB).toFixed(1) : '0') + ' MB/s');

export function loadText(view, limit) {
  const { cores, memory } = view.machine;
  const rows = view.sessions.slice(0, limit).map((s, i) => [
    `ROW: ${i + 1}`, JSON.stringify(s.name), JSON.stringify(s.project), `CPU ${Math.round(s.cpu)}%`, sizeText(s.memory), diskText(s.disk), [...s.doing, ...(s.left ? ['left over: ' + s.left.text] : [])].join(', '), s.heavy ? 'HEAVY' : 'ok',
  ].join(' | '));
  return [
    `RUNNING: ${view.sessions.length}`,
    `SHOWN: ${rows.length}`,
    `TOTAL: CPU ${(view.total.cpu / 100).toFixed(1)} of ${cores} cores | memory ${sizeText(view.total.memory)} of ${sizeText(memory)} | ${diskText(view.total.disk)}`,
    ...rows,
  ].join('\n');
}
