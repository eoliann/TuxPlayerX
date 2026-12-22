import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile(new URL('../src/core/vodProgress.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source.replace("import { invoke } from '@tauri-apps/api/core';", 'const invoke = globalThis.bridge;'),
  { compilerOptions: { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.ESNext } });
const requests = [];
globalThis.bridge = (route, args) => new Promise((resolve, reject) => requests.push({ route, args, resolve, reject }));
const storage = new Map();
const timers = [];
globalThis.window = Object.assign(new EventTarget(), {
  setTimeout: fn => timers.push(fn),
  localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
});
const { saveProgress, loadProgress, progressKey, syncProgress } =
  await import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64'));
const tick = () => new Promise(resolve => setImmediate(resolve));
let now = 1700000000000;
Date.now = () => ++now;
const movie = progressKey(17, 'movie', '42');
const episode = progressKey(17, 'episode', '42', 3);
const manual = progressKey(42, 'movie', '42');
const link = { commandId: 'a'.repeat(32), subscriptionId: 17, revision: 1 };
const poll = progressRevision => syncProgress([{ ...link, progressRevision }]);
saveProgress(movie, 29, 600);
assert.equal(loadProgress()[movie], undefined);
saveProgress(movie, 90.5, 600);
saveProgress(manual, 400, 800);
syncProgress([link]);
assert.equal(requests.length, 0);
poll(0);
const first = requests.shift();
assert.equal(first.route, 'remote_progress');
assert.deepEqual(first.args.changes.map(p => p.key), ['movie|42|']);
first.reject(Error('offline'));
await tick();
poll(1);
const retry = requests.shift();
assert.deepEqual(retry.args, first.args);
const remote = { key: 'episode|42|3', time: 160, duration: 600, updatedAt: ++now };
saveProgress(movie, 170, 600, true);
retry.resolve({ revision: 2, points: [remote, ...retry.args.changes] });
await tick();
assert.equal(loadProgress()[episode].time, 160);
assert.equal(loadProgress()[movie].time, 170);
assert.equal(loadProgress()[manual].time, 400);
timers.shift()();
const seek = requests.shift();
assert.equal(seek.args.changes[0].time, 170);
seek.resolve({ revision: 3, points: [remote, ...seek.args.changes] });
await tick();
poll(3);
assert.equal(requests.length, 0);
saveProgress(episode, 599, 600, true);
const done = requests.shift();
assert.equal(done.args.changes[0].time, 0);
done.resolve({ revision: 4, points: done.args.changes });
await tick();
assert.equal(loadProgress()[episode], undefined);
poll(5);
requests.shift().resolve({ revision: 5, points: [{ ...remote, key: 'movie|42|', time: 0, updatedAt: ++now }] });
await tick();
assert.equal(loadProgress()[movie], undefined);
syncProgress([]);
saveProgress(movie, 100, 600, true);
assert.equal(requests.length, 0);
console.log('Resume sync passed: offline retry, paired line, episode identity, seek, completion and disconnect.');
