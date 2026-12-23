import { readFileSync } from 'node:fs';
import { pickNext } from './seen.mjs';
import { rewriteShared } from './shared-file.mjs';
import { HELP_TEXT, clip, findByWords, formatItem, formatStatus, parseCommand, quiet, takesReplies } from './slack-text.mjs';

const CURRENT_MS = 60 * 60 * 1000;
const STALE_MS = 10 * 60 * 1000;
const FOLLOW_MS = 4 * 60 * 60 * 1000;
const THREADS_MAX = 300;
const DONE_MAX = 200;

function readState(file) {
  try {
    const s = JSON.parse(readFileSync(file, 'utf8'));
    return { current: s.current || null, threads: s.threads || {}, follows: Array.isArray(s.follows) ? s.follows : [], done: Array.isArray(s.done) ? s.done : [], waiting: Array.isArray(s.waiting) ? s.waiting : [], lastTs: String(s.lastTs || '') };
  } catch {
    return { current: null, threads: {}, follows: new Array(), done: new Array(), waiting: new Array(), lastTs: '' };
  }
}

export function createBridge({ user, channel, stateFile, slack, sessions, readSeen, markSeen, focus, send, ask, log, clock = Date.now }) {
  let queue = Promise.resolve();
  const queued = new Set();

  function update(change) {
    rewriteShared(stateFile, () => {
      const state = readState(stateFile);
      change(state);
      state.threads = Object.fromEntries(Object.entries(state.threads).slice(-THREADS_MAX));
      state.done = state.done.slice(-DONE_MAX);
      return state;
    });
  }

  async function post(text, thread = '') {
    const body = clip(text, 11000);
    const res = await slack('chat.postMessage', {
      channel,
      text: clip(body.replace(/\*\*|\[([^\]]*)\]\([^)]*\)/g, '$1'), 300),
      blocks: [{ type: 'markdown', text: body }],
      unfurl_links: false,
      unfurl_media: false,
      ...(thread ? { thread_ts: thread } : {}),
    });
    return String(res.ts || '');
  }

  const onAir = () => sessions().filter((s) => !s.offAir);
  const byId = (id) => onAir().find((s) => s.uuid === id || (s.local !== '' && s.local === id));
  const idOf = (item) => item.local || item.uuid;

  async function show(item, waiting, lead = '') {
    const ts = await post((lead ? lead + '\n\n' : '') + formatItem(item, { waiting, now: clock() }));
    update((state) => {
      state.current = { id: idOf(item), at: clock() };
      state.threads[ts] = idOf(item);
    });
    markSeen(item, {});
    focus(item);
  }

  async function next(lead = '') {
    const waiting = onAir().filter((s) => s.needsYou);
    const item = pickNext(waiting, readSeen());
    if (item) return show(item, waiting.length, lead);
    update((state) => { state.current = null; });
    const working = onAir().filter((s) => s.state === 'working').length;
    await post([lead, `Nothing needs you right now. ${working} ${working === 1 ? 'session is' : 'sessions are'} working.`].filter(Boolean).join('\n\n'));
  }

  async function open(words) {
    const found = findByWords(onAir(), words);
    if (found.length === 1) return show(found[0], 0);
    if (!found.length) return void (await post(`No open session matches "${quiet(words)}".`));
    await post('Which one?\n\n' + found.slice(0, 8).map((s) => `- open ${quiet(s.title)}`).join('\n'));
  }

  async function say(id, text, thread) {
    const item = byId(id);
    if (!item) return void (await post('That session is not open any more. Say **next** for another one.', thread));
    if (!takesReplies(item)) {
      const why = item.approval ? 'It is waiting for an approval, and only the app can give that.' : item.stopped ? 'It is not running right now, so nothing can reach it. Open it in the Claude app on your computer and answer there.' : 'It runs in bypass mode, which does not take messages from here.';
      return void (await post(`Not sent. ${why}${item.link ? ` [Open ${quiet(item.title)}](${item.link})` : ''}`, thread));
    }
    if (onAir().filter((s) => s.name === item.name).length > 1) return void (await post(`Not sent. Two running sessions are called "${quiet(item.name)}".${item.link ? ` [Open it](${item.link})` : ''}`, thread));
    const sentAt = clock();
    const result = await send(item.name, text);
    if (!result.ok) return void (await post(`Not sent: ${result.reason}.${item.link ? ` [Open ${quiet(item.title)}](${item.link})` : ''}`, thread));
    update((state) => {
      state.current = { id: idOf(item), at: clock() };
      state.follows = state.follows.filter((f) => f.id !== idOf(item)).concat({ id: idOf(item), thread, at: sentAt });
    });
    await post(`Sent to **${quiet(item.title)}**.${result.exact ? '' : ' The wording changed slightly on the way.'}${result.stray ? ' Claude also sent it to another session by mistake.' : ''} Its answer will show up here. **next** for the next one.`, thread).catch((e) => log(e instanceof Error ? e.message : 'could not confirm'));
  }

  async function handle(event) {
    const thread = event.thread_ts && event.thread_ts !== event.ts ? String(event.thread_ts) : '';
    const command = parseCommand(event.text);
    if (command.kind === 'help') return void (await post(HELP_TEXT, thread));
    if (command.kind === 'next') return next();
    if (command.kind === 'status') return void (await post(formatStatus(onAir(), clock())));
    if (command.kind === 'open') return open(command.words);
    const state = readState(stateFile);
    const current = state.current && clock() - state.current.at < CURRENT_MS ? state.current.id : '';
    const target = thread ? state.threads[thread] || '' : current;
    if (command.kind === 'drop') {
      const item = target ? byId(target) : undefined;
      if (!item) return next('Nothing to drop.');
      markSeen(item, { dropped: true });
      return next(`Dropped **${quiet(item.title)}** until it says something new.`);
    }
    if (command.kind === 'say' && target) return say(target, command.text, thread);
    const lead = command.kind === 'say' ? 'This did not go to a session, because none is on screen here. I took it as a question.\n\n' : '';
    await post(lead + quiet(await ask(command.text, onAir())), thread);
  }

  const isMine = (event) => event && event.type === 'message' && !event.subtype && !event.bot_id && event.user === user && event.channel === channel && typeof event.text === 'string' && typeof event.ts === 'string';

  function receive(event) {
    if (!isMine(event) || queued.has(event.ts) || readState(stateFile).done.includes(event.ts)) return queue;
    const { type, text, ts, thread_ts } = event;
    update((state) => {
      state.waiting = state.waiting.filter((e) => e.ts !== ts).concat({ type, user, channel, text, ts, thread_ts });
      if (Number(ts) > Number(state.lastTs || 0)) state.lastTs = ts;
    });
    return enqueue(event);
  }

  function enqueue(event) {
    queued.add(event.ts);
    queue = queue.then(async () => {
      update((state) => {
        state.waiting = state.waiting.filter((e) => e.ts !== event.ts);
        state.done.push(event.ts);
      });
      queued.delete(event.ts);
      const react = (method, name) => slack(method, { channel, timestamp: event.ts, name }).catch(() => {});
      if (clock() - Number(event.ts) * 1000 > STALE_MS) {
        await post('The Mac was asleep or offline when you wrote this, so nothing was sent. Say it again if you still want it.', String(event.thread_ts || event.ts));
        return;
      }
      await react('reactions.add', 'eyes');
      try {
        await handle(event);
      } catch (e) {
        log(e instanceof Error ? e.message : 'command failed');
        await post(`That did not work: ${quiet(e instanceof Error ? e.message : 'unknown error')}`, String(event.thread_ts || ''));
      }
      await react('reactions.remove', 'eyes');
    }).catch((e) => log(e instanceof Error ? e.message : 'could not answer'));
    return queue;
  }

  async function catchUp() {
    const { lastTs, waiting } = readState(stateFile);
    for (const event of waiting) if (!queued.has(event.ts)) enqueue(event);
    if (!lastTs) return update((state) => { state.lastTs = (clock() / 1000).toFixed(6); });
    const missed = new Array();
    let cursor = '';
    do {
      const res = await slack('conversations.history', { channel, oldest: lastTs, limit: '200', ...(cursor ? { cursor } : {}) });
      missed.push(...(res.messages || []));
      cursor = res.response_metadata?.next_cursor || '';
    } while (cursor);
    for (const m of missed.sort((a, b) => Number(a.ts) - Number(b.ts))) await receive({ ...m, channel });
    await queue;
  }

  function follow() {
    queue = queue.then(async () => {
      const { follows } = readState(stateFile);
      if (!follows.length) return;
      const all = onAir();
      const without = (f, list) => list.filter((x) => x.id !== f.id || x.at !== f.at);
      for (const f of follows) {
        const item = all.find((s) => idOf(s) === f.id);
        if (clock() - f.at > FOLLOW_MS) update((state) => { state.follows = without(f, state.follows); });
        else if (item && item.state !== 'working' && (item.approval || item.since > f.at)) {
          const ts = await post(`<@${user}> ` + formatItem(item, { now: clock() }), f.thread).catch((e) => log(e instanceof Error ? e.message : 'could not post'));
          if (!ts) continue;
          update((state) => {
            state.follows = without(f, state.follows);
            state.threads[ts] = f.id;
            if (!f.thread) state.current = { id: f.id, at: clock() };
          });
          markSeen(item, {});
        }
      }
    }).catch((e) => log(e instanceof Error ? e.message : 'could not follow up'));
    return queue;
  }

  return { receive, catchUp, follow, next, following: () => readState(stateFile).follows.length };
}
