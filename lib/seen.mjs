import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DATA_DIR } from './sessions.mjs';

const SEEN_FILE = join(DATA_DIR, 'seen.json');
const KEEP = 500;

export function readSeen(file = SEEN_FILE) {
  const out = new Map();
  try {
    const items = JSON.parse(readFileSync(file, 'utf8')).items;
    for (const it of Array.isArray(items) ? items : []) {
      if (it && typeof it.sessionId === 'string' && Number.isFinite(it.since) && Number.isFinite(it.shownAt)) out.set(it.sessionId, { since: it.since, shownAt: it.shownAt, dropped: it.dropped === true });
    }
  } catch {}
  return out;
}

const current = (item, seen) => {
  const mark = seen.get(item.uuid);
  return mark && mark.since === item.since ? mark : null;
};

export const isDropped = (item, seen) => current(item, seen)?.dropped === true;

export function markSeen(item, { dropped = false, now = Date.now(), file = SEEN_FILE } = {}) {
  const seen = readSeen(file);
  seen.set(item.uuid, { since: item.since, shownAt: now, dropped });
  const newest = (kind) => [...seen].filter(([, mark]) => mark.dropped === kind).sort(([, a], [, b]) => a.shownAt - b.shownAt).slice(-KEEP);
  const items = [...newest(true), ...newest(false)].map(([sessionId, mark]) => ({ sessionId, ...mark }));
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + '.' + process.pid + '.tmp';
  writeFileSync(tmp, JSON.stringify({ items }) + '\n', { mode: 0o600 });
  renameSync(tmp, file);
}

export function pickNext(items, seen) {
  const shownAt = (item) => current(item, seen)?.shownAt ?? 0;
  return items.filter((item) => !isDropped(item, seen)).sort((a, b) => shownAt(a) - shownAt(b))[0] ?? null;
}
