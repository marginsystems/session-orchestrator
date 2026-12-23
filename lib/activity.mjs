import { basename } from 'node:path';

const HEAD_CHARS = 400;
const SHELL = /^-?(?:zsh|bash|sh|dash|fish|login|tmux|screen)$/;
const TOOL_SERVER = /--service\b|\bmcp\b|mcp-server|language-server|\blsp\b/i;
const TEST_FILE = /(?:^|\/)(?:tests?|e2e|spec|__tests__)\/[^\s]+\.(?:[cm]?[jt]sx?|py|rb|sh)$|\.(?:test|spec)\.[cm]?[jt]sx?$/;
const PACKAGE = /node_modules\/(?:\.bin\/)?((?:@[\w.-]+\/)?[\w.-]+)/;
const RUNNER = String.raw`\b(?:npm|pnpm|yarn|bun)\s(?:run\s)?`;

const KINDS = [
  { kind: 'tests', pattern: new RegExp(String.raw`\b(?:vitest|jest|mocha|pytest|rspec|phpunit|cypress|xctest)\b|\s--test\b|${RUNNER}(?:t|test)\b|\b(?:cargo|go|swift|deno|dotnet|flutter|make|gradle|mvn)\stest\b|\bplaywright\S*\stest\b|\bxcodebuild\b.*\stest`) },
  { kind: 'install', pattern: new RegExp(String.raw`\b(?:npm|pnpm|yarn|bun)\s(?:ci|i|install|add|update)\b|\bpip3?\sinstall\b|\bbrew\s(?:install|upgrade)\b|\b(?:pod|bundle)\sinstall\b`) },
  { kind: 'check', pattern: new RegExp(String.raw`\b(?:eslint|prettier|biome|ruff|mypy|pyright|stylelint|swiftlint|clippy)\b|\btsc\b.*--noEmit|${RUNNER}(?:lint|typecheck|check|format)\b`) },
  { kind: 'build', pattern: new RegExp(String.raw`\b(?:tsc|webpack|rollup|rustc|swiftc|swift-frontend|swift-build|clang|cmake|ninja|xcodebuild|gradle|tsup|esbuild)\b(?!.*(?:\sserve\b|--watch))|\b(?:next|vite\S*|cargo|go|docker|swift|turbo|make|astro|nuxt)\sbuild\b|${RUNNER}build\b`) },
  { kind: 'dev', pattern: new RegExp(String.raw`\b(?:next-server|webpack-dev-server|nodemon|workerd|uvicorn|gunicorn|http\.server)\b|\b(?:next|astro|nuxt|wrangler\S*|turbo|remix|expo|webpack\S*)\s(?:dev|start|serve|preview)\b|\bvite(?:\.js)?(?:\s|$)|${RUNNER}(?:dev|start|serve|preview|watch)\b`) },
  { kind: 'video', pattern: /\b(?:ffmpeg|ffprobe)\b/ },
];
const REMOTE = /\bmergestorm\s+run\b/;
const BROWSER = /chrome-headless-shell|--headless\b|ms-playwright|Google Chrome for Testing/;

const LABELS = { tests: 'Running tests', install: 'Installing packages', check: 'Checking code', build: 'Building', dev: 'Dev server', video: 'Processing video', browser: 'Driving a browser', remote: 'On a Mergestorm machine' };

export function kindOf(command) {
  const head = command.slice(0, HEAD_CHARS);
  const words = head.split(/\s+/);
  if (SHELL.test(basename(words[0]))) return '';
  if (REMOTE.test(head)) return 'remote';
  if (BROWSER.test(head)) return 'browser';
  if (TOOL_SERVER.test(head)) return '';
  if (words.slice(1, 6).some((w) => TEST_FILE.test(w))) return 'tests';
  const short = words.map((w) => (w.includes('/') ? basename(w) : w)).join(' ');
  const text = short + ' ' + (PACKAGE.exec(head)?.[1] ?? '');
  return KINDS.find((k) => k.pattern.test(text))?.kind ?? '';
}

export const kindLabel = (kind) => LABELS[kind] ?? '';

export function programName(command) {
  const name = basename(command.slice(0, HEAD_CHARS).split(/\s+/)[0]).replace(/[^\w.+-]/g, '');
  return name.slice(0, 24);
}
