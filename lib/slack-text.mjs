const LIMIT = 2800;
const LIST_MAX = 8;
const NEEDS_MAX = 25;

const NEXT = /^(?:next|skip|what(?:['\u2019]?s| is) next|whats next)\s*[?.!]*$/i;
const STATUS = /^(?:status|sweep|queue)\s*[?.!]*$/i;
const HELP = /^(?:help|\?)$/i;
const DROP = /^drop\s*[.!]*$/i;
const OPEN = /^open\s+(.+)$/is;
const ASK = /^\?\s*(.+)$/s;

export function parseCommand(raw) {
  const text = String(raw ?? '').replace(/<@[A-Z0-9]+>/g, ' ').trim();
  if (!text) return { kind: 'help' };
  if (HELP.test(text)) return { kind: 'help' };
  if (NEXT.test(text)) return { kind: 'next' };
  if (STATUS.test(text)) return { kind: 'status' };
  if (DROP.test(text)) return { kind: 'drop' };
  const open = OPEN.exec(text);
  if (open) return { kind: 'open', words: open[1].trim() };
  const ask = ASK.exec(text);
  if (ask) return { kind: 'ask', text: unescapeSlack(ask[1].trim()) };
  return { kind: 'say', text: unescapeSlack(text) };
}

export function unescapeSlack(text) {
  return text
    .replace(/<(https?:[^|>]+)(?:\|[^>]*)?>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

export const quiet = (text) => String(text).replace(/<(?=[!@#])/g, '\u2039');

export function clip(text, limit = LIMIT) {
  const clean = String(text).trim();
  if (clean.length <= limit) return clean;
  if (!clean.includes('\n')) return clean.slice(0, limit).trimEnd() + '\u2026';
  const tail = clean.slice(-limit);
  const cut = tail.search(/\n/);
  return '(start cut)\n' + (cut >= 0 && cut < limit / 2 ? tail.slice(cut + 1) : tail).trim();
}

export function ago(since, now = Date.now()) {
  const minutes = Math.max(0, Math.round((now - since) / 60000));
  if (!since) return '';
  if (minutes < 1) return 'just now';
  if (minutes < 60) return minutes + ' min ago';
  if (minutes < 48 * 60) return Math.round(minutes / 60) + ' h ago';
  return Math.round(minutes / 1440) + ' days ago';
}

const heading = (item) => `**${quiet(item.title)}** \u00b7 ${quiet(item.project)}`;
const openLink = (item, label = 'Open in Claude') => (item.link ? `[${label}](${item.link})` : '');

export const takesReplies = (item) => !item.stopped && item.mode !== 'bypassPermissions' && !item.approval && item.name !== '';

export function formatItem(item, { waiting = 0, now = Date.now() } = {}) {
  const working = item.state === 'working';
  const parts = [heading(item) + (item.since && !working ? ` \u00b7 ${ago(item.since, now)}` : '')];
  if (working) parts.push('It is working right now. Anything you send reaches it at its next step.');
  else if (item.approval) parts.push(`Waiting for you to approve something in the session (${quiet(item.line || 'permission prompt')}).`);
  else {
    if (item.body) parts.push(quiet(clip(item.body)));
    if (item.line) parts.push('**' + quiet(item.line) + '**');
    if (!item.body && !item.line) parts.push('It has not said anything yet.');
  }
  const how = takesReplies(item) ? (working ? 'Reply here to message it' : 'Reply here to answer it') : item.approval ? 'Only the app can approve it' : item.stopped ? 'It is not running right now, so open it in the Claude app on your computer' : 'It runs in bypass mode, so answer it in the app';
  parts.push([how, openLink(item), waiting > 1 ? `${waiting} waiting` : ''].filter(Boolean).join(' \u00b7 '));
  return parts.join('\n\n');
}

const oneLine = (s) => clip(quiet(s.line).replace(/\s+/g, ' '), 160);
const titleLink = (s) => (s.link ? `[${quiet(s.title).replace(/[[\]]/g, '')}](${s.link})` : quiet(s.title));

export function formatStatus(sessions, now = Date.now()) {
  if (!sessions.length) return 'No sessions are open on the Mac.';
  const needs = sessions.filter((s) => s.needsYou);
  const waiting = sessions.filter((s) => s.state === 'waiting');
  const stopped = sessions.filter((s) => s.state === 'stopped');
  const count = (state) => sessions.filter((s) => s.state === state).length;
  const list = (items, line, max = LIST_MAX) => items.slice(0, max).map((s) => '- ' + line(s)).concat(items.length > max ? [`- and ${items.length - max} more`] : []).join('\n');
  const out = [`**Needs you: ${needs.length}**`];
  if (needs.length) out.push(list(needs, (s) => `${titleLink(s)} (${quiet(s.project)}): ${s.approval ? 'needs an approval' : oneLine(s)}${s.since ? ` \u00b7 ${ago(s.since, now)}` : ''}${s.stopped ? ' \u00b7 not running' : ''}`, NEEDS_MAX));
  if (stopped.length) out.push(`**Stopped before finishing: ${stopped.length}**`, list(stopped, (s) => `${titleLink(s)}${s.line ? ': ' + oneLine(s) : ''}`));
  if (waiting.length) out.push(`**Waiting on something else: ${waiting.length}**`, list(waiting, (s) => `${titleLink(s)}${s.line ? ': ' + oneLine(s) : ''}`));
  const working = count('working'), done = count('done');
  const rest = sessions.length - needs.length - stopped.length - waiting.length - working - done;
  out.push([`${working} working`, `${done} done`, rest ? `${rest} idle` : ''].filter(Boolean).join(' \u00b7 '));
  return out.join('\n\n');
}

export const HELP_TEXT = [
  '**next** shows the next session that needs you. Say it again to skip.',
  '**status** lists what is waiting and what is working.',
  '**drop** hides this one until the session says something new.',
  '**open <words>** brings up any session by its title.',
  '**? <question>** asks Claude about all your sessions.',
  'Anything else you type goes to the session on screen, or counts as a question when there is none. A reply in a thread goes to the session that thread is about.',
].join('\n\n');

export function findByWords(sessions, words) {
  const wanted = words.toLowerCase().split(/\s+/).filter(Boolean);
  const scored = sessions
    .map((s) => ({ s, hits: wanted.filter((w) => `${s.title} ${s.project}`.toLowerCase().includes(w)).length }))
    .filter((x) => x.hits > 0)
    .sort((a, b) => b.hits - a.hits);
  const best = scored[0]?.hits;
  return scored.filter((x) => x.hits === best).map((x) => x.s);
}
