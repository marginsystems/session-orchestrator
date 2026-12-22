import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { askAboutSessions, sendToSession } from './lib/claude-cli.mjs';
import { roster } from './lib/roster.mjs';
import { markSeen, readSeen } from './lib/seen.mjs';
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
const PLIST = join(homedir(), 'Library', 'LaunchAgents', LABEL + '.plist');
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

const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const launchctl = (...args) => execFileSync('launchctl', args, { stdio: 'pipe' });
const domain = () => 'gui/' + (process.getuid?.() ?? 0);

function stop() {
  try {
    launchctl('bootout', domain() + '/' + LABEL);
  } catch {}
}

async function install() {
  if (process.platform !== 'darwin') fail('--install sets up a macOS launch agent. Elsewhere, keep "node slack.mjs" running yourself.');
  readEnv();
  mkdirSync(APP_DIR, { recursive: true, mode: 0o700 });
  cpSync(join(HERE, 'lib'), join(APP_DIR, 'lib'), { recursive: true });
  cpSync(join(HERE, 'slack.mjs'), join(APP_DIR, 'slack.mjs'));
  const args = [process.execPath, join(APP_DIR, 'slack.mjs')].map((a) => `<string>${xml(a)}</string>`).join('');
  mkdirSync(dirname(PLIST), { recursive: true });
  writeFileSync(PLIST, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${LABEL}</string>
<key>ProgramArguments</key><array>${args}</array>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(process.env.PATH || '')}</string></dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>ProcessType</key><string>Interactive</string>
<key>ThrottleInterval</key><integer>30</integer>
<key>StandardOutPath</key><string>${xml(LOG_FILE)}</string>
<key>StandardErrorPath</key><string>${xml(LOG_FILE)}</string>
</dict></plist>
`);
  stop();
  for (let attempt = 0; ; attempt++) {
    try {
      launchctl('bootstrap', domain(), PLIST);
      break;
    } catch (e) {
      if (attempt >= 10) throw e;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  console.log('The Slack bridge is running and starts again by itself. Log: ' + LOG_FILE);
}

function uninstall() {
  stop();
  if (existsSync(PLIST)) unlinkSync(PLIST);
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
