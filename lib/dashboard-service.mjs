import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { copyApp, installedPort, isInstalled, isNewer, removeService, stableNode, startService, versionOf } from './service.mjs';
import { DATA_DIR } from './sessions.mjs';

const LABEL = 'com.marginsystems.session-orchestrator.dashboard';
const APP_DIR = join(DATA_DIR, 'app');
const FILES = ['lib', 'office', 'index.html', 'package.json', 'scan.mjs'];

export const DASHBOARD_LOG = join(DATA_DIR, 'dashboard.log');

const read = (command, args) => {
  try {
    return execFileSync(command, args, { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
  } catch {
    return '';
  }
};

function stopHandStarted(port) {
  for (const pid of read('lsof', ['-nP', '-t', `-iTCP:${port}`, '-sTCP:LISTEN']).split('\n').map(Number).filter(Boolean)) {
    if (/\/scan\.mjs(?:\s|$)/.test(read('ps', ['-ww', '-o', 'command=', '-p', String(pid)]))) process.kill(pid, 'SIGTERM');
  }
}

export async function installDashboard(from, port) {
  copyApp(from, APP_DIR, FILES);
  removeService(LABEL);
  stopHandStarted(port);
  await startService({ label: LABEL, command: [stableNode(), join(APP_DIR, 'scan.mjs'), '--clean-up', '--port', String(port)], log: DASHBOARD_LOG });
}

export const uninstallDashboard = () => removeService(LABEL);

export async function keepDashboardCurrent(from, port) {
  if (!isInstalled(LABEL) || installedPort(LABEL) !== port) return false;
  if (isNewer(versionOf(from), versionOf(APP_DIR))) await installDashboard(from, port);
  return true;
}
