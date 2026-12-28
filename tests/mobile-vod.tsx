// Development-only browser fixture. All service calls are mocked; no account or streams are used.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { MobileVod } from '../src/mobile/MobileVod';
import '../src/styles/globals.css';
import type { DownloadEntry } from '../src/core/downloads';

const calls: { cmd: string; args: Record<string, unknown> }[] = [];
const checks: string[] = [];
const state = { configured: false, loggedIn: false, failVlc: true, noResults: false, offline: false, noSubscriptions: false, years: false, cacheCleared: false };
let downloads: DownloadEntry[] = [];
const srt = '1\n00:00:00,050 --> 00:00:02,000\nBună seara! Știință și țară.';
let videoUrl = '';
const testWindow = window as unknown as { __TAURI_INTERNALS__: unknown; subtitleTest: unknown };
testWindow.__TAURI_INTERNALS__ = {
  invoke: async (cmd: string, args: Record<string, unknown>) => {
    calls.push({ cmd, args });
    switch (cmd) {
      case 'list_subscriptions': return state.noSubscriptions ? [] : [{ id: 1, name: 'Test source', type: 'xtream', isDefault: true }];
      case 'vod_categories': return [{ id: '1', name: 'Test category' }];
      case 'vod_items': {
        if (args.search === 'Wanted') return { items: [{ id: `wanted-${args.page}`, name: args.page === 11 ? 'Wanted second result' : 'Wanted movie on a later page', kind: 'movie' }], hasMore: args.page !== 11, nextPage: args.page === 11 ? null : 11 };
        if (args.search === 'absent') return { items: [], hasMore: false };
        if (args.search === 'empty batch') return args.page === 11 ? { items: [{ id: 'batch', name: 'empty batch found later', kind: 'movie' }], hasMore: false } : { items: [], hasMore: true, nextPage: 11 };
        if (args.search === 'slow') { await new Promise(resolve => setTimeout(resolve, 1200)); return { items: [{ id: 'stale', name: 'Stale slow result', kind: 'movie' }], hasMore: false }; }
        if (state.years) {
          const page = Number(args.page);
          return { items: [{ id: `y${page}`, name: page === 7 ? 'Rare old film (1968)' : `Recent film ${page}`, kind: 'movie', year: page === 7 ? null : '2024' }], hasMore: page < 40, nextPage: page < 40 ? page + 1 : null };
        }
        return { items: [{ id: '1', name: 'Test Movie', kind: 'movie', year: '2026' }], hasMore: false };
      }
      case 'vod_details': return {};
      case 'prepare_direct_stream': return { url: videoUrl, format: 'native' };
      case 'resolve_vod_stream': if (state.offline) throw new Error('No internet'); return videoUrl;
      case 'download_list': return structuredClone(downloads);
      case 'download_start': {
        const request = args.request as { kind: string; id: string; episodeNumber?: number };
        const entry = { id: 'd'.repeat(32), title: args.title, sourceKey: `${args.subscriptionId}|${request.kind}|${request.id}|${request.episodeNumber ?? ''}`, context: args.context, status: 'downloading', bytes: 10, totalBytes: 100, extension: 'webm', createdAt: 123, error: null, subtitleId: args.subtitleId, subtitleLabel: args.subtitleLabel, subtitleDelay: args.subtitleDelay } as DownloadEntry;
        downloads.push(entry); return structuredClone(entry);
      }
      case 'download_cancel': downloads.find(e => e.id === args.id)!.status = 'cancelled'; return;
      case 'download_delete': downloads = downloads.filter(e => e.id !== args.id); return;
      case 'download_play': {
        const entry = downloads.find(e => e.id === args.id)!;
        return { stream: { url: videoUrl, format: 'native' }, entry: structuredClone(entry), subtitle: entry.subtitleId ? { id: entry.subtitleId, content: srt } : null };
      }
      case 'download_set_subtitle': {
        const entry = downloads.find(e => e.id === args.id)!;
        entry.subtitleId = args.subtitleId as string | null; entry.subtitleLabel = args.label as string; entry.subtitleDelay = args.delay as number; return;
      }
      case 'subtitle_status': return { configured: state.configured, loggedIn: state.loggedIn };
      case 'subtitle_save_key': state.configured = Boolean(args.key); return;
      case 'subtitle_login': state.loggedIn = true; return;
      case 'subtitle_logout': state.loggedIn = false; return;
      case 'subtitle_search': return { items: state.noResults ? [] : [{ fileId: 123, name: 'movie.ro.srt', release: 'Test Movie BluRay', language: 'ro', downloads: 42, hearingImpaired: false }], totalPages: 1 };
      case 'subtitle_download': return { id: 'a'.repeat(64), content: srt };
      case 'subtitle_import': return { id: 'b'.repeat(64), content: args.content };
      case 'subtitle_cached': if (state.cacheCleared) throw new Error('Subtitle cache missing.'); return { id: args.id, content: srt };
      case 'open_external_player': if (state.failVlc) throw new Error('VLC test failure'); return;
      default: throw new Error(`Unexpected command: ${cmd}`);
    }
  },
};

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until<T>(read: () => T, label: string): Promise<NonNullable<T>> {
  for (let i = 0; i < 100; i++) { const result = read(); if (result) return result as NonNullable<T>; await wait(50); }
  throw new Error(`Timed out: ${label}`);
}
const button = (text: string) => Array.from((document.querySelector('[role="dialog"]') || document).querySelectorAll('button')).find(b => b.textContent?.trim() === text);
const click = async (text: string) => { const b = await until(() => button(text), text); if (b.disabled) throw new Error(`Disabled: ${text}`); b.click(); await wait(80); };
function value(input: HTMLInputElement, text: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}
function assert(ok: unknown, label: string) { if (!ok) throw new Error(label); checks.push(label); }
async function caption() {
  return until(() => {
    const t = document.querySelector('video')?.textTracks;
    return t && Array.from(t).find(track => track.label === 'External subtitle' && track.cues?.length);
  }, 'external captions loaded');
}

async function run() {
  localStorage.clear();
  const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 90;
  canvas.getContext('2d')!.fillRect(0, 0, 160, 90);
  const stream = canvas.captureStream(10);
  const recorder = new MediaRecorder(stream, { mimeType: 'video/webm' });
  const parts: Blob[] = [];
  recorder.ondataavailable = e => parts.push(e.data);
  const stopped = new Promise(resolve => { recorder.onstop = resolve; });
  recorder.start(); await wait(300); recorder.stop(); await stopped;
  stream.getTracks().forEach(t => t.stop());
  videoUrl = URL.createObjectURL(new Blob(parts, { type: 'video/webm' }));

  const root = createRoot(document.getElementById('root')!);
  root.render(<React.StrictMode><MobileVod reloadToken={0} onStatus={message => { document.body.dataset.status = message; }} /></React.StrictMode>);
  const movie = await until(() => Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('Test Movie')), 'movie');
  movie.click();
  await click('Mark as watched');
  assert(!!document.querySelector('[aria-label="Mark as unwatched"]'), 'Watched toggle is active');
  document.querySelector<HTMLButtonElement>('[aria-label="Mark as unwatched"]')!.click();
  await wait(100);
  assert(!!document.querySelector('[aria-label="Mark as watched"]'), 'Watched toggle clears');
  await click('Download for later');
  assert(downloads.length === 1 && !document.querySelector('video'), 'Download from mobile details without playback');
  await click('Play'); await click('Subtitles');
  await until(() => button('Load .srt') && !button('Load .srt')!.disabled, 'panel ready');
  assert(!button('Load .srt')!.disabled && button('Search')!.disabled, 'Local SRT available without API key');
  value(document.querySelector('input[placeholder="Paste your API key"]') as HTMLInputElement, 'test-key');
  await wait(20); await click('Save key'); await click('Search');
  assert(calls.find(c => c.cmd === 'subtitle_search')?.args.language === 'ro', 'Android subtitle search defaults to Romanian');
  (await until(() => Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('Test Movie BluRay')), 'subtitle result')).click();
  const track = await caption();
  assert(track.mode === 'showing', 'Android player renders selected subtitle');
  await until(() => downloads[0].subtitleId, 'subtitle saved');
  value(document.querySelector('[aria-label="Subtitle delay in seconds"]') as HTMLInputElement, '1.5'); await wait(120);
  assert(downloads[0].subtitleDelay === 1.5, 'Subtitle synchronization persists in offline copy');
  const player = document.querySelector<HTMLElement>('[aria-label="Close player"]')!.closest<HTMLElement>('[data-nav-scope]')!;
  const controls = player.querySelector<HTMLElement>('[aria-label="Playback controls"]')!;
  // Model the Android orientation bridge so fullscreen does not require browser permission.
  (window as Window & { TuxScreen?: unknown }).TuxScreen = { setLandscape: () => undefined };
  const fullscreen = player.querySelector<HTMLButtonElement>('[aria-label="Fullscreen"]')!;
  fullscreen.focus(); fullscreen.click();
  await wait(4400);
  assert(controls.inert && controls.getAttribute('aria-hidden') === 'true' && getComputedStyle(controls).opacity === '0', 'Fullscreen hides menus and progress even after a button retains focus');
  assert(document.activeElement === player, 'Hidden buttons release focus to the player for TV remote navigation');
  const downloadButton = Array.from(controls.querySelectorAll('button')).find(b => b.textContent?.includes('Download for later'))!;
  const bounds = downloadButton.getBoundingClientRect();
  assert(!controls.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)), 'Hidden download and subtitle controls cannot intercept touches');
  player.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
  await wait(80);
  assert(!controls.inert && controls.getAttribute('aria-hidden') === 'false', 'Touch reveals all playback controls again');
  const delayInput = player.querySelector<HTMLInputElement>('[aria-label="Subtitle delay in seconds"]')!;
  delayInput.focus();
  await wait(4200);
  assert(!controls.inert, 'Delay editing keeps controls available while the field is focused');
  player.focus();
  await wait(4400);
  assert(controls.inert, 'Controls hide again after leaving the delay field');
  player.click(); await wait(80);
  await click('Subtitles');
  await wait(4200);
  assert(!controls.inert && document.querySelector('[role="dialog"]'), 'Subtitle selection remains available during inactivity');
  await click('Close');
  await wait(4400);
  assert(controls.inert, 'Closing subtitle selection resumes automatic hiding');
  player.click(); await wait(80);
  document.querySelector<HTMLButtonElement>('[aria-label="Close player"]')!.click(); await wait(80);
  const downloaded = calls.filter(c => c.cmd === 'subtitle_download').length;
  (await until(() => Array.from(document.querySelectorAll('button')).find(b => /^(Play|Resume from .*)$/.test(b.textContent?.trim() || '')), 'replay')).click();
  assert(Math.abs((await caption()).cues![0].startTime - 1.55) < 0.001, 'Reopening a title restores its subtitle and delay');
  assert(calls.filter(c => c.cmd === 'subtitle_download').length === downloaded, 'Restoring a subtitle does not download it again');
  document.querySelector<HTMLButtonElement>('[aria-label="Close player"]')!.click(); await wait(80);
  await click('Back'); await click('Downloads (1)');
  assert(document.querySelector('progress') && !button('Play offline'), 'Mobile library shows progress and blocks incomplete playback');
  downloads[0].status = 'complete'; state.offline = true;
  await wait(1600); await click('Play offline');
  await caption();
  assert(document.body.textContent?.includes('Playing offline'), 'Offline video and saved subtitle open without resolving internet stream');
  document.querySelector<HTMLButtonElement>('[aria-label="Close player"]')!.click(); await wait(80);
  await click('Remove'); await click('Delete saved file');
  assert(downloads.length === 0, 'Mobile library deletes saved media through backend');
  await click('Back to catalogue');
  const search = document.querySelector<HTMLInputElement>('input[placeholder="Search movies"]')!;
  value(search, 'Wanted');
  await until(() => document.body.textContent?.includes('Wanted movie on a later page'), 'global search');
  assert(calls.some(c => c.cmd === 'vod_items' && c.args.search === 'Wanted' && c.args.categoryId === '*'), 'Search reaches whole provider catalogue');
  if (!document.body.textContent?.includes('Wanted second result')) await click('Load more titles');
  await until(() => document.body.textContent?.includes('Wanted second result'), 'pagination cursor');
  assert(calls.some(c => c.cmd === 'vod_items' && c.args.page === 11), 'Android search follows provider pagination cursor');
  value(search, 'empty batch');
  await until(() => button('Load more titles'), 'empty batch load more');
  await click('Load more titles');
  await until(() => document.body.textContent?.includes('empty batch found later'), 'empty batch continuation');
  assert(true, 'Empty search batches can load later matching pages');
  // Year filter: a complete list first, then a paginated portal catalogue.
  const yearSelect = document.querySelector<HTMLSelectElement>('[aria-label="Filter by year"]')!;
  const pickYear = async (text: string) => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(yearSelect, text);
    yearSelect.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(120);
  };
  value(search, ''); await until(() => document.body.textContent?.includes('Test Movie'), 'catalogue for years');
  const offered = Array.from(yearSelect.options).map(o => o.value).join();
  assert(offered === ',2026', 'Complete lists offer only the years they contain');
  await pickYear('2026');
  assert(document.body.textContent?.includes('Test Movie'), 'Year keeps its titles');
  state.years = true;
  const pagesRead = () => calls.filter(c => c.cmd === 'vod_items' && c.args.search === 'years').map(c => Number(c.args.page));
  await pickYear('');
  value(search, 'years');
  await until(() => document.body.textContent?.includes('Recent film 1'), 'portal page');
  await pickYear('1968');
  await until(() => document.body.textContent?.includes('Rare old film (1968)'), 'year on a later portal page');
  await wait(600);
  assert(!document.body.textContent?.includes('Recent film'), 'Year filter hides other years');
  assert(Math.max(...pagesRead()) === 11, 'Year filter reads at most ten further portal pages by itself');
  await click('Load more titles'); await wait(600);
  assert(Math.max(...pagesRead()) === 21 && new Set(pagesRead()).size === 21, 'Load more reads one more bounded batch without skipping pages');
  testWindow.subtitleTest = { ok: true, checks };
}
run().catch(error => { testWindow.subtitleTest = { ok: false, error: String(error), checks }; console.error(error); });
