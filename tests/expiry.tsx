// Cached subscription metadata is simulated; no provider is contacted.
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from '../src/desktop/App';
import { MobileSubscriptions } from '../src/mobile/MobileSubscriptions';
import type { AppSettings, Subscription } from '../src/core/types';
import '../src/styles/globals.css';

const checks: string[] = [];
const calls: string[] = [];
const testWindow = window as unknown as { __TAURI_INTERNALS__: unknown; expiryTest: unknown };
const date = (offset: number) => {
  const day = new Date(); day.setDate(day.getDate() + offset);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
};
const sub = (id: number, name: string, expiresAt: string): Subscription => ({ id, name, expiresAt, type: 'm3u', url: 'https://example.test/playlist.m3u', isDefault: false });
let subscriptions = [sub(1, 'Cached zero date', '0000-00-00 00:00:00'), sub(2, 'Future subscription', date(30)), sub(3, 'Unlimited subscription', 'Unlimited')];
const settings: AppSettings = { theme: 'dark', networkCacheMs: 3000, autoLoadDefault: false, autoRestart: false, externalPlayerCommand: 'vlc', epgUrl: '', epgTimezoneMode: 'auto', epgTimeOffsetMinutes: 0, resumeLastChannel: false, playbackEngine: 'auto', checkUpdates: false };
testWindow.__TAURI_INTERNALS__ = { invoke: async (cmd: string, args: { id?: number } = {}) => {
  calls.push(cmd);
  switch (cmd) {
    case 'get_settings': return settings;
    case 'list_subscriptions': return structuredClone(subscriptions);
    case 'shutdown_playback': return;
    case 'refresh_subscription_info': {
      const current = subscriptions.find(sub => sub.id === args.id)!;
      current.expiresAt = '2027-12-19';
      return { status: 'Active', expiresAt: current.expiresAt, activeConnections: 0, maxConnections: 1 };
    }
    default: throw new Error(`Unexpected command: ${cmd}`);
  }
} };
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(read: () => unknown, label: string) {
  for (let i = 0; i < 100; i++) { if (read()) return; await wait(50); }
  throw new Error(`Timed out: ${label}`);
}
function assert(ok: unknown, label: string) { if (!ok) throw new Error(label); checks.push(label); }
async function run() {
  localStorage.clear(); localStorage.setItem('tuxplayerx.infoRefreshedAt', String(Date.now()));
  let root = createRoot(document.getElementById('root')!);
  root.render(<App />);
  await until(() => calls.filter(c => c === 'list_subscriptions').length >= 2, 'cached subscriptions loaded'); await wait(100);
  assert(!document.body.textContent?.includes('Subscription expiring soon'), 'Cached zero dates do not trigger the startup expiry warning');
  const navigation = Array.from(document.querySelectorAll('nav button')).find(b => b.textContent?.trim() === 'Subscriptions') as HTMLButtonElement;
  navigation.click();
  await until(() => document.body.textContent?.includes('Subscription form'), 'subscriptions page');
  await until(() => document.body.textContent?.includes('Cached zero date'), 'subscription cards');
  assert(document.body.textContent?.includes('Unknown') && !document.body.textContent?.includes('0000-00-00'), 'Desktop card displays Unknown instead of an invalid cached date');
  assert(document.body.textContent?.includes(date(30)) && document.body.textContent?.includes('Unlimited'), 'Valid dates and unlimited subscriptions remain visible');
  assert(!calls.includes('refresh_subscription_info'), 'Cached-date correction works without refreshing provider information');
  subscriptions = [...subscriptions, sub(4, 'Actually expired', date(-1)), sub(5, 'Actually expiring', date(2))];
  root.unmount(); root = createRoot(document.getElementById('root')!); root.render(<App />);
  await until(() => document.body.textContent?.includes(`Actually expired: expired on ${date(-1)}`), 'real expiry alert');
  assert(document.body.textContent?.includes('Actually expiring: expires in 2 days'), 'Real expired and soon-expiring subscriptions still produce warnings');
  assert(!document.body.textContent?.includes('Cached zero date: expired'), 'A zero date stays out of warnings when real expiries are present');
  root.unmount(); root = createRoot(document.getElementById('root')!);
  root.render(<MobileSubscriptions onChanged={() => {}} onStatus={() => {}} />);
  await until(() => document.body.textContent?.includes('Cached zero date'), 'mobile cards');
  assert(document.body.textContent?.includes('Expires: Unknown') && !document.body.textContent?.includes('0000-00-00'), 'Mobile subscription cards also hide invalid cached dates');
  Array.from(document.querySelectorAll('button')).find(button => button.textContent?.trim() === 'Refresh info')!.click();
  await until(() => document.body.textContent?.includes('Expires: 2027-12-19'), 'mobile refreshed expiry');
  assert(calls.includes('refresh_subscription_info'), 'Mobile Refresh info requests provider data and reloads the saved expiry');
  root.unmount(); root = createRoot(document.getElementById('root')!); root.render(<App />);
  await until(() => Array.from(document.querySelectorAll('nav button')).some(button => button.textContent?.trim() === 'Subscriptions'), 'desktop reopened');
  (Array.from(document.querySelectorAll('nav button')).find(button => button.textContent?.trim() === 'Subscriptions') as HTMLButtonElement).click();
  await until(() => document.body.textContent?.includes('2027-12-19'), 'desktop saved expiry');
  assert(true, 'Refreshed real-format expiry remains visible when the subscription screen reopens');
  testWindow.expiryTest = { ok: true, checks };
}
run().catch(error => { testWindow.expiryTest = { ok: false, error: String(error), checks }; console.error(error); });
