import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';

const TRIES = 10;
const PAUSE_MS = 500;

const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const launchctl = (...args) => execFileSync('launchctl', args, { stdio: 'pipe' });
const domain = () => 'gui/' + (process.getuid?.() ?? 0);
const plistOf = (label) => join(homedir(), 'Library', 'LaunchAgents', label + '.plist');

export const agentPlist = ({ label, command, path, log }) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${xml(label)}</string>
<key>ProgramArguments</key><array>${command.map((a) => `<string>${xml(a)}</string>`).join('')}</array>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(path)}</string></dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>ProcessType</key><string>Interactive</string>
<key>ThrottleInterval</key><integer>30</integer>
<key>StandardOutPath</key><string>${xml(log)}</string>
<key>StandardErrorPath</key><string>${xml(log)}</string>
</dict></plist>
`;

export const isInstalled = (label) => existsSync(plistOf(label));

export function installedPort(label) {
  try {
    return Number(/<string>--port<\/string><string>(\d+)<\/string>/.exec(readFileSync(plistOf(label), 'utf8'))?.[1] ?? 0);
  } catch {
    return 0;
  }
}

export function stableNode(program = process.execPath, path = process.env.PATH || '') {
  const real = (file) => {
    try {
      return realpathSync(file);
    } catch {
      return '';
    }
  };
  const target = real(program);
  return path.split(delimiter).filter(Boolean).map((folder) => join(folder, basename(program))).find((file) => target && real(file) === target) ?? program;
}

function stop(label) {
  try {
    launchctl('bootout', domain() + '/' + label);
  } catch {}
}

export function copyApp(from, to, files) {
  mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const file of files) cpSync(join(from, file), join(to, file), { recursive: true });
}

export async function startService({ label, command, log }) {
  const plist = plistOf(label);
  mkdirSync(dirname(plist), { recursive: true });
  writeFileSync(plist, agentPlist({ label, command, path: process.env.PATH || '', log }));
  stop(label);
  for (let attempt = 0; ; attempt++) {
    try {
      launchctl('bootstrap', domain(), plist);
      return;
    } catch (e) {
      if (attempt >= TRIES) throw e;
      await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
    }
  }
}

export function removeService(label) {
  stop(label);
  if (isInstalled(label)) unlinkSync(plistOf(label));
}

export function versionOf(folder) {
  try {
    return String(JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')).version);
  } catch {
    return '0';
  }
}

export function isNewer(version, than) {
  const [a, b] = [version, than].map((v) => v.split('.').map(Number));
  const at = [0, 1, 2].find((i) => (a[i] || 0) !== (b[i] || 0));
  return at !== undefined && (a[at] || 0) > (b[at] || 0);
}
