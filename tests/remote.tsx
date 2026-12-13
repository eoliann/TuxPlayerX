import React from 'react';
import { createRoot } from 'react-dom/client';
import { RemoteDeviceSettings } from '../src/core/components/RemoteDeviceSettings';
import type { RemoteStatus } from '../src/core/remote';
import '../src/styles/globals.css';
const checks: string[] = []; let changed = 0;
let state: RemoteStatus = { portalUrl: 'https://example.test', deviceId: null, deviceName: '', pairCode: null, expiresAt: null, paired: false, owner: null, lastSync: null, error: null };
const win = window as unknown as { __TAURI_INTERNALS__: unknown; subtitleTest: unknown };
win.__TAURI_INTERNALS__ = { invoke: async (cmd: string, args: Record<string, unknown>) => {
  if (cmd === 'remote_status') return structuredClone(state);
  if (cmd === 'remote_pair_start') { state = { ...state, portalUrl: String(args.portalUrl), deviceName: String(args.deviceName), deviceId: 'a'.repeat(32), pairCode: 'ABCD2345', expiresAt: Date.now() / 1000 + 600 }; return structuredClone(state); }
  if (cmd === 'remote_sync') { state = { ...state, paired: true, owner: 'owner', pairCode: null, lastSync: Date.now() / 1000 }; return 1; }
  if (cmd === 'remote_disconnect') { state = { ...state, deviceId: null, pairCode: null, paired: false, owner: null }; return; }
  throw new Error('Unexpected test command');
} };
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(read: () => unknown) { for (let i = 0; i < 100; i++) { if (read()) return; await wait(50); } throw new Error('Timed out'); }
const button = (text: string) => Array.from(document.querySelectorAll('button')).find(item => item.textContent?.trim() === text);
async function click(text: string) { await until(() => button(text) && !button(text)!.disabled); button(text)!.click(); await wait(100); }
function assert(ok: unknown, label: string) { if (!ok) throw new Error(label); checks.push(label); }
async function run() {
  createRoot(document.getElementById('root')!).render(<RemoteDeviceSettings onDataChanged={() => changed++} onStatus={() => {}} />);
  await click('Generate pairing code');
  assert(document.body.textContent?.includes('ABCD-2345'), 'App shows an eight-character pairing code instead of asking for a portal password');
  assert(document.body.textContent?.includes('https://tpx.adymedia.ro'), 'Portal address is visible on the TV screen');
  await click('Sync now');
  assert(document.body.textContent?.includes('Paired with owner') && changed === 1, 'Sync displays account identity and refreshes subscriptions');
  await click('Disconnect');
  assert(button('Confirm disconnect') && document.body.textContent?.includes('remain'), 'Unpairing asks for confirmation and retains local subscriptions and downloads');
  await click('Confirm disconnect');
  assert(button('Generate pairing code'), 'Disconnected device can be paired again');
  win.subtitleTest = { ok: true, checks };
}
run().catch(error => { win.subtitleTest = { ok: false, error: String(error), checks }; });
