import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

// Run the production sync logic with isolated device storage and a controllable Tauri bridge.
const source = await readFile(new URL('../src/core/watchlist.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source.replace("import { invoke } from '@tauri-apps/api/core';", 'const invoke = globalThis.bridge;'),
  { compilerOptions: { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.ESNext } });
const storage = new Map();
globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
globalThis.window = Object.assign(new EventTarget(), { setTimeout });
const requests = [];
globalThis.bridge = (route, args) => new Promise((resolve, reject) => requests.push({ route, args, resolve, reject }));
const { watchlistKey, readList, toggleTitle, syncWatchlists, syncFailed } =
  await import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64'));
const tick = () => new Promise(resolve => setImmediate(resolve));
const key = watchlistKey(7);
const movie = { id: '42', kind: 'movie', name: 'Movie', cmd: 'vod 42' };
const show = { id: '42', kind: 'series', name: 'Show', episodes: [1, 2] };
const poll = revision => syncWatchlists([{ commandId: 'a'.repeat(32), subscriptionId: 7, revision }]);

storage.set(key, JSON.stringify([movie]));
poll(1);
const first = requests.shift();
assert.equal(first.route, 'remote_watchlist');
assert.equal(first.args.changes[0].item.cmd, movie.cmd);
first.reject(new Error('offline'));
await tick();
assert.ok(syncFailed(key));
poll(2);
const retry = requests.shift();
assert.deepEqual(retry.args, first.args);
toggleTitle(key, movie);
retry.resolve({ revision: 2, items: [movie, show] });
await tick();
assert.deepEqual(readList(key).items, [show]);
assert.equal(readList(key).pending[0].remove, true);
poll(2);
const removal = requests.shift();
assert.equal(removal.args.changes[0].remove, true);
removal.resolve({ revision: 3, items: [show] });
await tick();
assert.deepEqual(readList(key).pending, []);
assert.ok(!syncFailed(key));
poll(3);
assert.equal(requests.length, 0);
poll(4);
requests.shift().resolve({ revision: 4, items: [] });
await tick();
assert.deepEqual(readList(key).items, []);
syncWatchlists([]);
toggleTitle(key, show);
assert.equal(requests.length, 0);
assert.deepEqual(readList(key).items, [show]);
console.log('Watchlist migration, retry, concurrent edits, remote removal and disconnect passed.');
