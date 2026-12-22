import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const MILLION = 1000000;
const AUTO_WINDOW = 400000;
const AUTO_WINDOW_MODELS = /^claude-(?:(?:fable|mythos|opus|sonnet|haiku)-5(?:-\d{1,2})?|opus-4-[78])$/;

function readClaudeSettings() {
  try {
    return JSON.parse(readFileSync(join(homedir(), '.claude', 'settings.json'), 'utf8')) || {};
  } catch {
    return {};
  }
}

function windowSize(value) {
  const m = /^(\d+(?:\.\d+)?)\s*([km]?)$/i.exec(String(value ?? '').trim());
  if (!m) return 0;
  return Number(m[1]) * ({ k: 1000, m: MILLION }[m[2].toLowerCase()] || 1);
}

export function contextWindow(model, claudeSettings = readClaudeSettings()) {
  if (/\[1m\]$/i.test(model)) return MILLION;
  const id = model.replace(/-\d{8}$/, '');
  if (!AUTO_WINDOW_MODELS.test(id)) return 0;
  const own = claudeSettings.modelSettings?.[id]?.autoCompactWindow;
  return Math.min(MILLION, windowSize(own ?? claudeSettings.autoCompactWindow) || AUTO_WINDOW);
}
