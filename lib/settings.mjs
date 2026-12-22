import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR, roomLabel } from './sessions.mjs';

const SETTINGS_FILE = join(DATA_DIR, 'settings.json');
export const SETTINGS_MAX_BYTES = 4096;
const ORDER_MAX = 64;
const SPEEDS = [1, 2, 3];

const DEFAULT_SETTINGS = { order: new Array(), anonymize: false, titles: false, speed: 1, sound: false, onboardedAt: null, streamer: false, onAir: new Array() };
const SETTING_KEYS = Object.keys(DEFAULT_SETTINGS);
// eslint-disable-next-line no-control-regex
const ORDER_ITEM_RE = /^[^\u0000-\u001f<>]{1,64}$/;

export function validateSettings(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'settings must be an object' };
  const out = {};
  for (const [k, v] of Object.entries(input)) {
    if (!SETTING_KEYS.includes(k)) return { error: 'unknown key ' + k.slice(0, 40) };
    if (k === 'order' || k === 'onAir') {
      if (!Array.isArray(v) || v.length > ORDER_MAX) return { error: k + ' must be an array of at most ' + ORDER_MAX };
      if (!v.every((x) => typeof x === 'string' && ORDER_ITEM_RE.test(x))) return { error: k + ' items must be short strings' };
      if (new Set(v).size !== v.length) return { error: k + ' items must be unique' };
      out[k] = v;
    } else if (k === 'speed') {
      if (!SPEEDS.includes(v)) return { error: 'speed must be one of ' + SPEEDS.join(', ') };
      out.speed = v;
    } else if (k === 'onboardedAt') {
      if (v !== null && !(typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v)))) return { error: 'onboardedAt must be null or an ISO date' };
      out.onboardedAt = v;
    } else {
      if (typeof v !== 'boolean') return { error: k + ' must be a boolean' };
      out[k] = v;
    }
  }
  return { value: out };
}

export function loadSettings() {
  try {
    const raw = readFileSync(SETTINGS_FILE, 'utf8');
    if (raw.length > SETTINGS_MAX_BYTES * 4) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw);
    const kept = {};
    for (const k of SETTING_KEYS) {
      if (!(k in parsed)) continue;
      const r = validateSettings({ [k]: parsed[k] });
      if (r.value) Object.assign(kept, r.value);
    }
    return { ...DEFAULT_SETTINGS, ...kept };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(next) {
  mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  const tmp = SETTINGS_FILE + '.' + process.pid + '.tmp';
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, SETTINGS_FILE);
}

export function priorityRank(room, order) {
  let i = order.indexOf(room.id);
  if (i < 0) i = order.findIndex((x) => x.toLowerCase() === roomLabel(room.root).toLowerCase());
  return i < 0 ? Infinity : i;
}
