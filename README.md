# session-orchestrator

A local-only, retro pixel-art "agent office" for your Claude Code sessions.

If session-orchestrator is useful to you, please [star the repository](https://github.com/marginsystems/session-orchestrator): it helps other developers find it.

![Session Orchestrator: floors of pixel critters at their desks, the Boss Office on top](docs/office.gif)

<!-- The recording lives at docs/office.gif. Record the office in demo mode (index.html?demo=1&onboarding=0, around 1280x720, 10 to 20 seconds, under 5 MB) so no real project names appear, and replace that one file. -->

Every project folder is a floor, every Claude Code session is a pixel critter at its desk, and a Boss Office sits on top. The orchestrator's queue stands in the Secretary's waiting room, in queue order. An elevator carries agents between floors.

Everything on screen reflects something that really happens:

- Working: the critter types and the CRT scrolls. Waiting: in the orchestrator's queue, standing in the waiting room. Idle: blinks, sips coffee, stretches, and eventually naps.
- Permission modes: a session in bypass permissions mode has a glowing computer; auto mode has a small green light on its screen. A session that is waiting for you to approve a tool call shows `NEED OK` and a blinking `!` on its screen, and stays at its desk.
- You prompt a session directly: the boss gets up, rides the elevator to that session's desk, they exchange a short line, and he goes back to his chair.
- One session messages another: the sender walks to the recipient's desk (via the elevator when on another floor).
- A new session starts: a desk drops in on the project's floor, a dust puff, and the new critter rides up from the Lobby and sits. A brand-new project gets a new floor that slides in.
- `next` (see below): the front of the line gets waved through by the secretary and walks into the Boss Office.

Nothing leaves your machine unless you set up the optional [Slack bridge](#slack-from-your-phone). See [Privacy](#privacy).

## Install

### As a Claude Code plugin

In a Claude Code session:

```
/plugin marketplace add marginsystems/session-orchestrator
/plugin install session-orchestrator@session-orchestrator
```

Then run `/office` (also available as `/session-orchestrator:office`). It starts `node scan.mjs` in the background if it is not already running and prints the local URL, `http://127.0.0.1:7777`.

From a shell, the same thing is:

```
claude plugin marketplace add marginsystems/session-orchestrator
claude plugin install session-orchestrator@session-orchestrator
```

### Plain `git clone`

```
git clone https://github.com/marginsystems/session-orchestrator
cd session-orchestrator
node scan.mjs
```

Open http://127.0.0.1:7777. Node 18 or newer, no `npm install`.

### Demo, no server

Open `index.html?demo=1` straight from disk. It runs a scripted office with generic names: ten agents in four rooms, a boss queue, boss visits, new sessions joining and the secretary flow. Add `&chaos=0..3` for how much the critters fidget, chat and doze (default 1, 0 turns the layer off, 3 is lively), `&night=1` for dimmed lights, `&hud=0` to hide the header, `&speed=2` to speed it up, `&onboarding=0` to skip the tour. Settings persist in `localStorage` there.

## Run options

```
node scan.mjs                 # serves http://127.0.0.1:7777
node scan.mjs --once          # prints counts only
node scan.mjs --once --json   # prints the state.json snapshot
node scan.mjs --ensure        # starts the server in the background if it is not running
node scan.mjs --status        # prints what needs you, what stopped and how many are working
node scan.mjs --load          # prints the 10 sessions that use the most CPU, memory and disk
node scan.mjs --install       # macOS: starts the server at login and cleans up after archived sessions
node scan.mjs --uninstall     # undoes --install
```

Flags: `--port <n>`, `--anonymize-rooms` (rooms become Room A, B, C, for screen recordings), `--show-titles` (shows session titles as name tags above the critters), `--max <n>` (agent cap, default 80; every project keeps its newest session, also above the cap, and a room holds at most 24 agents), `--rest-after <seconds>` (the server stops following the sessions for the page when no page has asked for that long, default 60, and starts again with the next request; the clean-up goes on), `--clean-up` (see [Clean-up](#clean-up)).

Floors are named after the GitHub repository, or the folder when there is no remote. Sessions started without a folder share one floor, `No folder`. Session titles are hidden unless you opt in.

## Settings

Click the gear in the header. The panel is a small retro window over the office.

- **Floor priority**: the list of projects. Drag a row, or use the up and down buttons (or the arrow keys on a focused row). Floor order is priority: the highest priority sits right under the Boss Office, the lowest just above the Lobby. The building re-stacks with the floors sliding into place. Projects you have not ordered go below the ordered ones, alphabetically, the same order as the Claude Code sidebar when it groups sessions by project. Floors are named like the sidebar too: the GitHub repository name, or the folder name when there is no remote.
- **Anonymize rooms**: hides project names (Room A, B, C).
- **Show session titles**: shows a small name tag above each critter.
- **Streamer mode**: hides the session names of every sidebar that is not ticked as on stream; see below. With it on, each row in the floor list gets a tick box (or press Space on a focused row).
- **Demo speed**: 1x, 2x or 3x, for the demo.
- **Sound**: stored for later, nothing plays yet.
- **Reset onboarding**: replays the tour.

Settings are saved to `~/.session-orchestrator/settings.json` through the loopback server (`GET /settings`, `POST /settings`). `POST` takes a JSON object with only the known keys (`order`, `anonymize`, `titles`, `speed`, `sound`, `onboardedAt`, `streamer`, `onAir`), is limited to 4 KB, requires `Content-Type: application/json`, and is accepted only from the same origin. Without a server (demo, or a copy of the page opened from disk) settings fall back to `localStorage`.

## Load

The **Load** tab next to **Agents** shows what every running session uses on this computer, heaviest first: CPU (100% is one core), memory and disk reads and writes, added up over all of the session's processes. On macOS, memory is what Activity Monitor shows, with the part that was compressed or swapped out, so it can add up to more than the computer has. Under the title it says what the session is running: tests, a build, a dev server, a browser and so on. `On a Mergestorm machine` means the work runs elsewhere through `mergestorm run`, so it adds next to nothing to the numbers of this computer. When a session works in both places, the row says so: `Running tests here`, `Also on a Mergestorm machine`. Sessions that use about 7% of the computer or more are marked as heavy. `http://127.0.0.1:7777/#load` opens the tab directly.

- **Whose session it is**: a session you filed into a section of the Claude Code sidebar shows that section's name. Any other session shows its floor's name, which comes from the folder it was started in. The section comes from the Claude desktop app's own settings file, so this works on macOS only.
- **Which process belongs to which session**: everything below the session's own process. A process that has left the tree, such as a dev server whose shell has exited or a test browser that was never closed, counts for the session that started it: Claude Code puts the session's id in the environment of everything it starts. When that session is not running any more, the process gets a row that says `Closed`, `Archived` or `Left over`. A process without that id goes to the session whose folder it runs in. When several sessions share that folder it gets a row of its own, `Shared by N sessions`.
- **Leftovers**: a yellow line under a session names what it left running, with its age and a **Stop** button: `Left over: test browser, 3 h`. For a session that is still running, only what has been out of its process tree for an hour or more counts, since something newer may still be in use. What was already out when the server started counts from its own start, because nobody saw when it was let go. Nothing there stops by itself; for archived sessions see [Clean-up](#clean-up). The line leaves out the tools that the clean-up leaves alone.
- **Cost**: a reading every 4 seconds, only while the tab is open. It uses `ps`, `lsof` and, for the disk numbers on macOS, `osascript`; all three come with the system. Elsewhere the disk column stays empty.
- **Privacy**: command lines stay in the server. Of a process's environment only the session's id is kept. The page gets the labels, or the name of the busiest program when there is no label for it. The tab shows session titles, also with **Show session titles** off, except when rooms are anonymized. In streamer mode a session of a sidebar that is not ticked shows only the name of its section or floor, `Name hidden` and its numbers. `POST /stop` takes only the id of a yellow line, from the same origin, so a page can stop nothing else.

`node scan.mjs --load` prints the 10 heaviest sessions in the terminal (`--load 20` for more), and `/orchestrate load` shows them in a Claude Code session.

## Clean-up

Archiving a session ends the session, not what it started: a dev server or a test browser that has left its process tree keeps running. `node scan.mjs --install` takes care of that on macOS. It copies the app to `~/.session-orchestrator/app` and keeps it running with a launch agent, from login on, with no page or Claude app open. `--ensure` (and so `/office` and `/orchestrate`) updates that copy when it comes from a newer version. `node scan.mjs --uninstall` stops it. Elsewhere, keep `node scan.mjs --clean-up` running yourself. Without `--clean-up` the server never stops anything.

Every 30 seconds it looks for processes that an archived session started and that are still running. What it finds twice in a row is asked to quit, and forced to after 5 seconds. So a leftover is gone about a minute after you archive, or after the computer wakes up.

It only stops a process when all of this is true:

- It carries the id of the session that started it, and the Claude app lists that session as archived.
- That session is not running, and the process no longer hangs below a session, a terminal or any other program.
- Nothing below it belongs to another session.
- It is not a tool that other work shares: `adb`, `tmux`, `watchman`, Gradle and Kotlin daemons, databases, containers, `ssh-agent` and `gpg-agent`. Apps in `/Applications` are left alone, except a headless test browser.

To keep something running, start it with `SESSION_ORCHESTRATOR_KEEP=1` in its environment. That is also the way to share a server between sessions: it belongs to the session that started it, even when another session in the same folder uses it. What was stopped is in `~/.session-orchestrator/dashboard.log`.

## Streamer mode

Turn it on in the settings panel, then tick the floors that may be on stream. A floor is a project, the same group the Claude Code sidebar shows. Everything you leave unticked is off air, and so is a project that is new since you ticked them:

- It shows its name and nothing about its sessions. In the office the floor is greyed out around its sign, and its agents keep generic names and never show a session title. In the **Load** tab each of its sessions shows the name of its sidebar section, or the project's name when it is in none, and `Name hidden`, without what it is doing.
- Session titles of off-air floors are not in `state.json` or `load.json` at all, so nothing on the page or in the API leaks them.
- A ticked floor looks as usual. The **Load** tab shows its session titles; the office does when **Show session titles** is on.
- Queue items whose session is not an on-air agent (an off-air floor, not on screen, or no session) are deferred. They are left out of `line`, `queue` and `queueSize`, their agents sit idle at their desks instead of waiting, and `state.json` carries `deferred: <count>`. Nothing is written to `queue.json`: the queue is deferred, not changed, and turning streamer mode off returns the full line in the original order.
- `node scan.mjs --next-info` picks the first item that is not deferred and prints its `QUEUE_INDEX` in `queue.json`. When nothing is eligible it prints `QUEUE: nothing on air`. `/next` and `/orchestrate` follow that and never mention deferred items.

Project and section names stay visible in streamer mode. If those are private too, turn on **Anonymize room names**: it replaces them with `Room A`, `Room B` and so on, and hides session titles in the **Load** tab.

## Onboarding

The first time you open the office, the Boss walks you through six short steps: your office, floors and critters, the three states, setting priorities (you drag a floor, and confetti follows), the boss queue and `next`, and the privacy promise. Skip any time with Skip or Esc. Add `?onboarding=1` to force it, or `?onboarding=0` to suppress it.

## Orchestrator: `/orchestrate` and `/next`

Run `/orchestrate` in one session to make it the orchestrator; running it in another session hands the job over. It starts with the open sessions that need you, the same list as in [Slack](#slack-from-your-phone), and understands the same words: `next`, `status`, `open <words>` and `drop`. `/orchestrate status` and `/orchestrate open <words>` answer in any session, without making it the orchestrator. Items it adds by hand come first; when none are left, the open sessions follow. In that session, `/next` brings the front of the queue into the Boss Office. Every item `/next` shows names its session exactly as the sidebar does, with its project and how full its context window is (`node scan.mjs --next-info` prints the title, project and token count for the front of the queue).

When the queue has nothing for you, `/next` checks in with an idle session instead: the one asleep longest on the highest-priority floor that has not been asked in the last 24 hours (on-air floors only in streamer mode). A session qualifies only if it has a matching desktop-session record with a title; without one, `/next` reports only that the queue is empty or nothing is on air, with no check-in. It asks the session what is next and whether it can be closed out, the answer comes back to the orchestrator, and you choose: close it out, go ahead with its next step, or leave it. The orchestrator records each check-in in `~/.session-orchestrator/checkins.json`.

### Without an orchestrator

No session has to keep the queue. Ask your sessions (for example in your `CLAUDE.md`) to end every turn with one line, and `/next` works from what they say:

```
STATUS: <state> - <one short line>
```

`needs-you` puts a session in the line with that sentence as its question. Other words (`waiting`, `done`, `idle`) are shown as they are and never queue. `/next` goes round the line, the item you have not seen longest first. `node scan.mjs --drop <session id>` hides one until that session says something new. What you have seen is kept in `~/.session-orchestrator/seen.json`.

## Slack, from your phone

An optional bridge puts the same queue in one private Slack channel. It runs on your computer and connects out to Slack, so there is no server, no public address and nothing to open in your router. The computer has to be awake.

| You type | You get |
| --- | --- |
| `next` | The next session that needs you, with its question. Again to skip it. |
| `status` | What needs you, what stopped before finishing, what is waiting on something else, and how many are working. |
| `drop` | The item on screen is hidden until that session says something new. |
| `open <words>` | Any open session, by its title. |
| `? <question>` | An answer from Claude about all your sessions. |
| anything else | Sent to the session on screen. Its answer comes back when it is done. |

A reply in a thread goes to the session that thread is about. When no session has been on screen for an hour, plain text is treated as a question. The bridge never posts on its own: you ask, or a session you wrote to answers.

Every item has an **Open in Claude** link when Remote Control is on for that session. Use it for what Slack cannot do:

- Approving a tool call. Only the app can.
- A session in bypass permissions mode. Claude Code holds messages from a session in another permission mode, so the bridge does not try.
- A decision the session must hear from you in person. What you type in Slack reaches it as a message passed on by another Claude session, and Claude does not take that as your approval of something it needs permission for.

Sessions that are open in the app but not running, for example after a restart, are listed too. Nothing can be delivered to them and they have no link, so open them in the Claude app on your computer. Old runs of scheduled tasks are left out.

### Set it up

You need Node 22 or newer, macOS for `--install`, and the `claude` command signed in.

1. At https://api.slack.com/apps choose **Create New App**, then **Paste a manifest**, and paste [docs/slack-manifest.json](docs/slack-manifest.json). It asks for three permissions: read messages in private channels it is invited to, post, and react.
2. Under **Basic Information**, generate an app-level token with the `connections:write` scope. Under **Install App**, install it and copy the bot token.
3. Create a private channel with only you in it and type `/invite @session-orchestrator`.
4. Write `~/.session-orchestrator/slack.env` and run `chmod 600` on it. The bridge refuses a file other users can read.

```
SLACK_APP_TOKEN=xapp-...
SLACK_BOT_TOKEN=xoxb-...
SLACK_CHANNEL=C...
SLACK_USER=U...
```

5. From a clone of this repository, run `node slack.mjs --install`. It copies the bridge to `~/.session-orchestrator/slack-app` and keeps it running with a launch agent. Run it again after an update. `node slack.mjs --hello` posts a first message, `node slack.mjs --uninstall` stops it, and plain `node slack.mjs` runs it in the terminal.

`SLACK_USER` is your own member id: messages from anyone else, from bots and from other channels are ignored. Optional keys: `CLAUDE_BIN` (path of the `claude` command) and `SLACK_ASK_MODEL` (model for `?` questions, default `sonnet`). Messages you wrote while the computer was asleep are not acted on later than ten minutes; the bridge says so instead.

## The `next` contract

An orchestrator session (or anything else) writes `~/.session-orchestrator/focus.json` when you want a session brought to the boss:

```
{"sessionId": "local_...", "at": "2026-10-06T12:00:00Z"}
```

`sessionId` may be a desktop `local_...` id or a transcript uuid. `scan.mjs` only reads the file, never writes it, maps the id to an agent the same way message senders are mapped, and adds `focus: {agentId, at}` to `state.json`. The secretary waves that agent through, it walks into the Boss Office, stands in front of his desk and says a generic line while the boss looks up. It goes back to its desk when focus changes or clears. An unknown session sends a Guest up from the Lobby. A missing file or one older than 24 hours means no focus.

The waiting room is the orchestrator's queue. The orchestrator saves it to `~/.session-orchestrator/queue.json` with `node scan.mjs --queue <its own session id> <session id or null> ...` whenever the queue changes:

```
{"at": "2026-10-06T12:00:00Z", "orchestrator": "local_...", "items": [{"sessionId": "local_..."}, {"sessionId": null}]}
```

`orchestrator` is the orchestrator session's own id: prompts typed there do not send the boss out of his office.

Every item stands in the waiting room in that order, front first, so a long queue is a crowded room: queued sessions that are on screen walk up from their desks, and items without a session (or whose session is not on screen) stand there as guests. `state.json` gives the full line in `line`, an agent id or `null` per item. The server only reads the file. When the file is missing, has no items left or is older than 24 hours, the line is built from the open sessions themselves, running or not: every session that waits for an approval, and every idle session whose last message ends with a `STATUS: needs-you` line, by floor priority and then oldest first. `state.json` lists the queued agents in `queue` and the total number of items in `queue.json`, including items without a session, in `queueSize`.

## state.json

```
{
  generatedAt,
  rooms:  [{id, label}],
  agents: [{id, name, room, state, title?}],
  events: [{id, kind: "message", at, from, to}
         | {id, kind: "boss_visit", at, to}
         | {id, kind: "join", at, agentId}],
  focus:  {agentId, at} | null,
  queue:  [agentId, ...],
  queueSize: number,
  deferred: number
}
```

- `rooms` are already in priority order. A room carries `offAir: true` while streamer mode is on and the floor is not ticked.
- `deferred` is the number of queue items held back by streamer mode (0 otherwise).
- A `boss_visit` is emitted for a genuine human prompt in a transcript. Tool results, cross-session messages, task notifications, system reminders, scheduled-task wrappers and other injected turns do not count (`lib/prompts.mjs`).
- A `join` is emitted when a session whose transcript was created recently appears after the server started. Sessions that existed at startup are not announced.

## Privacy

- No network calls from the office. The server binds to 127.0.0.1 only, rejects other Host headers, and the page loads no external resource. Zero npm dependencies; Node built-ins only.
- Everything under `~/.claude` and the Claude desktop session metadata is only read, never written. This tool writes only in `~/.session-orchestrator`: `settings.json`, and `seen.json` for what `/next` has shown you.
- Transcript content, file paths, branch names and message text are never emitted. Agents get names derived from a hash of the session id, and ids in `state.json` are hashes too. In the office, session titles appear only if you turn them on; the [Load](#load) tab names each session by its title unless you anonymize rooms or streamer mode hides its floor. Command lines of processes are read to tell a test run from a build and never leave the server. Speech bubbles come from a fixed generic set.
- The Slack bridge is off until you create its token file. Once on, it sends to your channel what you ask for: session titles, project names and the last message of a session. Messages to sessions and `?` questions go through your own `claude` command. It logs connection problems, never message text. A message that is waiting its turn is kept in `~/.session-orchestrator/slack-state.json`, readable only by you, until the bridge starts on it. Sessions on off-air floors stay out of Slack while streamer mode is on.
- The demo uses generic names only.

## How state is detected

Sessions are the ones your Claude Code sidebar lists: when the Claude desktop app's session metadata exists, the office shows the sessions of the account you used most recently that are not archived, whatever their age; other accounts and archived sessions are left out. Without that metadata (terminal only), it shows transcripts changed in the last 7 days. For each shown transcript in `~/.claude/projects/<slug>/<uuid>.jsonl`, the tail of the file gives the working directory and the last conversation entry. Claude Code records the live status of every running session in `~/.claude/sessions`, and that status wins: `busy` is `working`, `waiting` is waiting for an approval, `idle` is `idle`. The rest of this paragraph is the fallback for versions that do not record it. A session is `working` if the file changed within 30 seconds, or its last entry is a tool call or a user prompt with no reply yet (up to 2 minutes). A session in the orchestrator's queue is `waiting`; anything else is `idle`, and idle for 30 minutes shows the sleepy "z". The permission mode comes from the desktop session metadata. A session that is not in bypass permissions mode and whose last entry is a tool call older than 15 seconds is shown as waiting for an approval (`approval: true` in `state.json`, never asleep), except scheduled-routine runs, which nobody can approve; `perm` is `bypass` or `auto` when it runs in those modes. Cross-session messages are found as `<cross-session-message from-session="local_...">` turns in the recipient transcript; the sender id is mapped to a transcript through the Claude desktop session metadata, and an unmapped sender walks in from the lobby as a visitor.

## Known limits

- Tested on macOS only. Transcripts are read from `~/.claude/projects` on any OS, but the Claude desktop app session metadata is read from `~/Library/Application Support/Claude`, so on Linux and Windows cross-session senders show as visitors, `local_...` ids in `focus.json` do not resolve, and session titles are unavailable.
- `local_...` session ids exist only for sessions started in the Claude desktop app. For a terminal session, write its transcript uuid to `focus.json` instead.
- At most 80 agents and 24 per floor are shown (`--max` raises the agent cap). Every project keeps a floor with its newest session, also above that cap. Without the desktop app's session metadata, only transcripts changed in the last 7 days count.
- The office is a browser tab on `127.0.0.1:7777`; `/office` always uses that port. There is no in-app pane yet.
- No sound yet.
- The Slack bridge does not see thread replies written while the computer was asleep, and it cannot tell two running sessions with the same name apart, so it does not message those.

## Code layout

`scan.mjs` is the server, `slack.mjs` is the optional Slack bridge, and `lib/` holds their helpers (`lib/slack-*.mjs` and `lib/claude-cli.mjs` belong to the bridge only). `index.html` holds the markup and styles; the page code lives in `office/*.js`, classic scripts loaded in this order:

- `base.js`: query params, constants, palette, math and random helpers, pixel fonts and text drawing, the typed lookups (`elementById`, `canvasById`, `context2d`) and the `TYPE_ONLY` type-example constant.
- `sprites.js`: critter sprite data and the head and body canvases.
- `props.js`: windows, furniture and desk drawing.
- `building.js`: state, layout, floors, walls, labels, static layers and the floor animation.
- `actors.js`: the task system, walking, elevator, trips, boss visits, focus, queue and join or leave.
- `render.js`: per-frame drawing of agents, bubbles, the elevator cab and effects.
- `behavior-desk.js`: the desk-floor helpers for the behavior layer: water-cooler trips (idle agents wander to a cooler or coffee machine, chat in pairs of up to three, and always walk back; any real task ends the trip), the boss breaking up chats and naps, and the working neighbour's "SHH".
- `behavior.js`: the small social layer: personality, boredom, the rules table (contagion, chat, fidget, sleep spreads, line shuffle, water cooler, boss effect, shh) and the `?chaos=` level.
- `data.js`: applying server state, polling, settings load and save.
- `demo.js`: the scripted demo.
- `ui.js`: settings panel, hit buttons, drag and keyboard.
- `tour.js`: the onboarding tour.
- `main.js`: boot, the frame loop and the `window.__office` test hook.

## Tests

The app itself has no runtime dependencies. `npm install` installs dev tools only (ESLint and TypeScript); `npm run check` runs lint, typecheck (the server and the page scripts) and the dependency-free unit tests (`test/unit.mjs`, `test/roster.mjs` and `test/slack.mjs`).

`test/check.mjs` is a dev-only Playwright script and not a dependency of the app. Install Playwright in a scratch directory outside the repo and run:

```
PW_DIR=<dir containing node_modules/playwright> SHOTS=<scratch dir> node test/check.mjs
```

The server and live sections bind free ports picked at start; set `SO_TEST_PORT=<n>` to use `n`, `n+1` and `n+2` instead.

Two tiers:

- Quick: `TIER=quick PW_DIR=<dir> node test/check.mjs` (or `ONLY=quick`, or `npm run test:quick` with `PW_DIR` exported) runs the unit, server and live sections and one viewport (1280x720 at device pixel ratio 1) of the demo, ui, names, behavior and cooler sections. It takes about 20 seconds. Use it while iterating.
- Full: `PW_DIR=<dir> SHOTS=<dir> node test/check.mjs` (or `npm run test:full`) runs everything at all eight viewport and pixel-ratio combinations plus the CPU and pause-when-hidden section. It takes one to two minutes. Run it before a PR.

The browser sections do not wait in real time. The test pages set `window.__officeHold` before load, which stops the page stepping itself, and the tests drive the simulation with `window.__office.advance(seconds)`, which steps the same task generators at the 15 frames a second the page runs at. `advance` and the hold exist only for tests; a page without `__officeHold` behaves as before. Live sections still use real time for the server's two-second rescan and the settings POST, and the perf section samples real CPU time and frames. Up to six sections run at once (`JOBS=<n>` changes that); each prints its output as a block, in a fixed order. `TIMES=1` also prints how long each section took.

`ONLY=unit,server,live,demo,ui,perf` runs a subset (`leave`, `behavior` and `cooler` also work; `ui` includes `leave`, `behavior` and `cooler`). It covers human prompt detection against synthetic fixtures, the settings API (validation, size limit, origin checks, persistence, priority and queue order) against a temporary `HOME`, the settings panel, the tour, the queue and secretary, boss visits and joins, layout and alignment, console errors, CPU and pause-when-hidden at 1280x720, 1920x1080, 750x1000 and 390x844 at device pixel ratios 1 and 2.

## Roadmap

- An in-app pane, so the office lives inside the Claude Code window instead of a browser tab. Planned, not built.
- Sound.
- A hook that writes `focus.json` for you.

MIT licensed.
