import { mkdirSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const TRIES = 100;
const PAUSE_MS = 10;
const pause = new Int32Array(new SharedArrayBuffer(4));

export function rewriteShared(file, compose) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const lock = file + '.lock';
  for (let tries = 0; tries < TRIES; tries++) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      Atomics.wait(pause, 0, 0, PAUSE_MS);
    }
  }
  try {
    const tmp = file + '.' + process.pid + '.tmp';
    writeFileSync(tmp, JSON.stringify(compose()) + '\n', { mode: 0o600 });
    renameSync(tmp, file);
  } finally {
    try {
      rmdirSync(lock);
    } catch {}
  }
}
