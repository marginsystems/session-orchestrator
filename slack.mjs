import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { askAboutSessions, sendToSession } from './lib/claude-cli.mjs';
import { roster } from './lib/roster.mjs';
import { markSeen, readSeen } from './lib/seen.mjs';
import { copyApp, removeService, stableNode, startService } from './lib/service.mjs';
import { DATA_DIR } from './lib/sessions.mjs';
import { loadSettings } from './lib/settings.mjs';
import { slackCall, slackSocket } from './lib/slack-api.mjs';
import { createBridge } from './lib/slack-bridge.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ENV_FILE = join(DATA_DIR, 'slack.env');
const STATE_FILE = join(DATA_DIR, 'slack-state.json');
const FOCUS_FILE = join(DATA_DIR, 'focus.json');
const APP_DIR = join(DATA_DIR, 'slack-app');
const LOG_FILE = join(DATA_DIR, 'slack.log');
const LABEL = 'com.marginsystems.session-orchestrator.slack';
const KEYS = { SLACK_BOT_TOKEN: /^xoxb-/, SLACK_APP_TOKEN: /^xapp-/, SLACK_CHANNEL: /^[CG][A-Z0-9]+$/, SLACK_USER: /^[UW][A-Z0-9]+$/ };
const FOLLOW_TICK_MS = 15 * 1000;

const log = (line) => console.log(new Date().toISOString() + ' ' + line);
const flag = (name) => process.argv.slice(2).includes(name);

function fail(message) {
  console.error(message);
  process.exit(1);
}

function readEnv() {
  if (!existsSync(ENV_FILE)) fail(`Missing ${ENV_FILE}. See "Slack" in the README.`);
  if (statSync(ENV_FILE).mode & 0o077) fail(`${ENV_FILE} can be read by other users. Run: chmod 600 "${ENV_FILE}"`);
  const env = Object.fromEntries(readFileSync(ENV_FILE, 'utf8').split('\n').flatMap((line) => {
    const m = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
    return m ? [[m[1], m[2].replace(/^(["'])(.*)\1$/, '$2')]] : [];
  }));
  for (const [key, shape] of Object.entries(KEYS)) if (!shape.test(env[key] || '')) fail(`${key} is missing or malformed in ${ENV_FILE}`);
  for (const key of ['CLAUDE_BIN', 'SLACK_ASK_MODEL']) if (env[key]) process.env[key] = env[key];
  return env;
}

async function install() {
  if (process.platform !== 'darwin') fail('--install sets up a macOS launch agent. Elsewhere, keep "node slack.mjs" running yourself.');
  readEnv();
  copyApp(HERE, APP_DIR, ['lib', 'slack.mjs']);
  await startService({ label: LABEL, command: [stableNode(), join(APP_DIR, 'slack.mjs')], log: LOG_FILE });
  console.log('The Slack bridge is running and starts again by itself. Log: ' + LOG_FILE);
}

function uninstall() {
  removeService(LABEL);
  console.log('The Slack bridge is stopped. Your tokens are still in ' + ENV_FILE);
}

function writeFocus(item) {
  const tmp = FOCUS_FILE + '.' + process.pid + '.tmp';
  writeFileSync(tmp, JSON.stringify({ sessionId: item.local || item.uuid, at: new Date().toISOString() }) + '\n', { mode: 0o600 });
  renameSync(tmp, FOCUS_FILE);
}

async function run() {
  const env = readEnv();
  const slack = (method, params) => slackCall(env.SLACK_BOT_TOKEN, method, params);
  const bridge = createBridge({
    user: env.SLACK_USER,
    channel: env.SLACK_CHANNEL,
    stateFile: STATE_FILE,
    slack,
    sessions: () => roster({ settings: loadSettings() }),
    readSeen,
    markSeen,
    focus: writeFocus,
    send: sendToSession,
    ask: askAboutSessions,
    log,
  });
  if (flag('--hello')) {
    await bridge.next(`<@${env.SLACK_USER}> I am connected to your sessions. Type **next**, **status** or **help** here any time. First one:`);
    return;
  }
  roster({ settings: loadSettings() });
  const catchUp = () => bridge.catchUp().catch((e) => log(e.message));
  slackSocket({ appToken: env.SLACK_APP_TOKEN, onEvent: bridge.receive, onReady: () => { log('connected'); catchUp(); }, log });
  setInterval(() => { if (bridge.following()) bridge.follow(); }, FOLLOW_TICK_MS);
}

if (flag('--uninstall')) uninstall();
else if (typeof WebSocket === 'undefined') fail('The Slack bridge needs Node 22 or newer.');
else if (flag('--install')) await install();
else await run();
