import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const APP_CONFIG = join(homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
const cache = new Map();

function savedScopes(file) {
  const hit = cache.get(file);
  try {
    const st = statSync(file);
    const key = st.mtimeMs + ':' + st.size;
    if (hit && hit.key === key) return hit.scopes;
    const scopes = JSON.parse(readFileSync(file, 'utf8'))?.preferences?.epitaxyPrefs?.['dframe-group-scopes'] ?? {};
    cache.set(file, { key, scopes });
    return scopes;
  } catch {
    return hit?.scopes ?? {};
  }
}

export function sidebarSections(desktop, file = APP_CONFIG) {
  const scopes = savedScopes(file);
  const out = new Map();
  for (const rec of desktop.values()) {
    const scope = scopes[rec.scope];
    const id = scope?.assignments?.['code:' + rec.local];
    const section = id && Array.isArray(scope.groups) ? scope.groups.find((g) => g?.id === id) : null;
    if (typeof section?.name === 'string' && section.name.trim()) out.set(rec.local, section.name.trim());
  }
  return out;
}
