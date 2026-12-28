// Development-only browser fixture. All service calls are mocked; no account or streams are used.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { VodView } from '../src/desktop/components/VodView';
import '../src/styles/globals.css';
import type { DownloadEntry } from '../src/core/downloads';

const calls: { cmd: string; args: Record<string, unknown> }[] = [];
const checks: string[] = [];
const state = { subsro: false, subdl: false, configured: false, loggedIn: false, failVlc: true, noResults: false, offline: false, noSubscriptions: false, years: false, cacheCleared: false };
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
      case 'subtitle_status': return { subsro: state.subsro, subdl: state.subdl, configured: state.configured, loggedIn: state.loggedIn };
      case 'subtitle_save_key':
        if (args.provider === 'Subs.ro') { state.subsro = Boolean(args.key); return; }
        if (args.provider === 'SubDL') { state.subdl = Boolean(args.key); return; }
        state.configured = Boolean(args.key); return;
      case 'subtitle_login': state.loggedIn = true; return;
      case 'subtitle_logout': state.loggedIn = false; return;
      case 'subtitle_search':
        if (!state.noResults && args.provider === 'SubDL') throw new Error('test outage');
        if (!state.noResults && args.provider === 'Subs.ro') return { items:[{fileId:'subsro:8', name:'Romanian', release:'Test Movie 2020', language:'ro'}],totalPages:1 };
        return { items: state.noResults ? [] : [{ fileId: 123, name: 'movie.ro.srt', release: 'Test Movie BluRay', language: 'ro', downloads: 42, hearingImpaired: false }], totalPages: 1 };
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
  let root = createRoot(document.getElementById('root')!);
  const view = () => <React.StrictMode><VodView reloadToken={0} onPlaybackStart={() => {}} onStatus={message => { document.body.dataset.status = message; }} /></React.StrictMode>;
  root.render(view());
  await until(() => Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('Test Movie')), 'movie');
  Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('Test Movie'))!.click();
  await click('Mark as watched');
  assert(!!document.querySelector('[aria-label="Mark as unwatched"]'), 'Watched toggle is active');
  document.querySelector<HTMLButtonElement>('[aria-label="Mark as unwatched"]')!.click();
  await wait(100);
  assert(!!document.querySelector('[aria-label="Mark as watched"]'), 'Watched toggle clears');
  await click('Play');
  await click('Subtitles · Search / Load .srt');
  await until(() => button('Load .srt') && !button('Load .srt')!.disabled, 'panel ready');
  assert(button('Search')?.disabled, 'Online search requires a key');
  assert(!button('Load .srt')?.disabled, 'Local import does not require a key');
  const key = document.querySelector('input[placeholder="Paste your API key"]') as HTMLInputElement;
  value(key, 'test-key'); await wait(20); await click('Save key');
  assert(!button('Search')?.disabled, 'Key enables anonymous search');
  for (const source of ['Subs.ro', 'SubDL']) {
    value(document.querySelector('input[aria-label="' + source + ' API key"]') as HTMLInputElement, 'mock-key');
    await wait(20);
    await click('Save ' + source);
  }
  await click('Search');
  await until(() => document.body.textContent?.includes('test outage'), 'provider failure');
  assert(document.body.textContent?.includes('Subs.ro · Romanian'), 'Subs.ro results survive SubDL failure');
  assert(calls.find(c => c.cmd === 'subtitle_search')?.args.language === 'ro', 'Romanian is the default search language');
  assert(calls.find(c => c.cmd === 'subtitle_search')?.args.query === 'Test Movie', 'Current movie title is prefilled');
  assert(!calls.some(c => c.cmd === 'subtitle_login'), 'Anonymous search does not log in');
  const result = await until(() => Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('Test Movie BluRay')), 'result');
  result.click();
  const track = await caption();
  assert(track.mode === 'showing', 'Downloaded subtitle is showing');
  assert(track.cues?.[0] && (track.cues[0] as VTTCue).text.includes('Știință'), 'Romanian diacritics survive download and display');
  const delay = document.querySelector('[aria-label="Subtitle delay in seconds"]') as HTMLInputElement;
  value(delay, '1.5'); await wait(100);
  assert(Math.abs((await caption()).cues![0].startTime - 1.55) < 0.001, 'Positive subtitle delay shifts captions later');
  const online = () => calls.filter(c => c.cmd === 'subtitle_search' || c.cmd === 'subtitle_download').length;
  const onlineBefore = online();
  const replay = async () => {
    await click('Close');
    (await until(() => Array.from(document.querySelectorAll('button')).find(b => /^(Play|Resume from .*)$/.test(b.textContent?.trim() || '')), 'replay')).click();
    await until(() => document.querySelector('video'), 'player reopened');
    await wait(150);
  };
  await replay();
  assert(Math.abs((await caption()).cues![0].startTime - 1.55) < 0.001, 'Reopening a title restores its subtitle and delay');
  assert(online() === onlineBefore, 'Restoring a subtitle does not use the subtitle services');
  state.cacheCleared = true; await replay();
  assert(!document.querySelector('track'), 'A cleared subtitle cache does not block playback');
  state.cacheCleared = false; await replay(); await caption();
  await click('Open in VLC');
  assert(document.querySelector('video'), 'VLC launch failure preserves embedded playback');
  const external = calls.filter(c => c.cmd === 'open_external_player').at(-1)!;
  assert(external.args.subtitleId === 'a'.repeat(64) && external.args.subtitleDelay === 1.5, 'VLC receives selected subtitle ID and delay');
  await click('Off');
  assert(!document.querySelector('track'), 'Turning subtitles off removes the external track');
  await replay();
  assert(!document.querySelector('track'), 'A subtitle turned off stays off after reopening');
  await click('Subtitles · Search / Load .srt');
  await until(() => !button('Load .srt')?.disabled, 'panel');
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  const dt = new DataTransfer(); dt.items.add(new File([srt], 'romanian.srt', { type: 'text/plain' }));
  input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true }));
  await caption();
  assert(calls.some(c => c.cmd === 'subtitle_import' && c.args.content === srt), 'Local SRT import uses the same rendering and VLC cache flow');
  await click('Subtitles · Search / Load .srt');
  await until(() => !button('Load .srt')?.disabled, 'panel');
  await click('Show API key & optional account · Anonymous');
  const username = document.querySelector('input[autocomplete="username"]') as HTMLInputElement;
  value(username, 'test-user');
  const passwords = Array.from(document.querySelectorAll('input[type="password"]')) as HTMLInputElement[];
  value(passwords.at(-1)!, 'test-password'); await wait(20);
  await click('Sign in (optional)');
  assert(button('Sign out'), 'Optional account login is available');
  await click('Sign out');
  assert(button('Sign in (optional)'), 'Sign out restores anonymous mode');
  state.noResults = true;
  await click('Search');
  assert(document.body.textContent?.includes('No subtitles found'), 'Empty search results give a useful message');
  await click('Close');
  state.failVlc = false;
  await click('Open in VLC');
  assert(!document.querySelector('video'), 'Successful VLC handoff stops embedded playback');

  await click('Download for later');
  const firstDownload = calls.filter(c => c.cmd === 'download_start').at(-1)!;
  assert((firstDownload.args.request as { kind: string }).kind === 'movie', 'Movie can be downloaded from details without starting playback');
  await click('Back'); await click('Downloads (1)');
  assert(document.querySelector('progress') && !button('Play offline'), 'Partial downloads show progress and cannot be played offline');
  await click('Cancel download');
  assert(document.body.textContent?.includes('Cancelled') && !button('Play offline'), 'Cancelled downloads are not advertised as playable');
  await click('Remove');
  assert(downloads.length === 1, 'Remove asks for confirmation before deleting the file');
  await click('Delete saved file');
  assert(downloads.length === 0, 'Confirmed removal updates the library');
  await click('Back to catalogue');
  await until(() => Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('Test Movie')), 'movie');
  Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('Test Movie'))!.click();
  const playAgain = await until(() => Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Play' || b.textContent?.trim().startsWith('Resume from')), 'play again');
  playAgain.click(); await wait(100);
  await click('Subtitles · Search / Load .srt');
  await until(() => !button('Load .srt')?.disabled, 'panel');
  const offlineInput = document.querySelector('input[type="file"]') as HTMLInputElement;
  const offlineFile = new DataTransfer(); offlineFile.items.add(new File([srt], 'offline.ro.srt', { type: 'text/plain' }));
  offlineInput.files = offlineFile.files; offlineInput.dispatchEvent(new Event('change', { bubbles: true })); await caption();
  await click('Download for later');
  assert(downloads[0].subtitleId === 'b'.repeat(64), 'Download includes the selected subtitle for offline viewing');
  downloads[0].status = 'complete'; downloads[0].bytes = 100;
  await click('Close'); await click('Downloads (1)');
  await until(() => button('Play offline'), 'completed download');
  state.offline = true;
  const resolves = calls.filter(c => c.cmd === 'resolve_vod_stream').length;
  await click('Play offline'); await caption();
  assert(calls.filter(c => c.cmd === 'resolve_vod_stream').length === resolves, 'Offline playback does not resolve or contact the streaming provider');
  assert(document.body.textContent?.includes('Playing offline'), 'Saved video opens with its subtitle and an offline indicator');
  const offlineDelay = document.querySelector('[aria-label="Subtitle delay in seconds"]') as HTMLInputElement;
  value(offlineDelay, '2'); await wait(50); await click('Close');
  assert(downloads[0].subtitleDelay === 2, 'Offline subtitle timing is saved for later viewing');
  await click('Play offline');
  assert(Math.abs((await caption()).cues![0].startTime - 2.05) < 0.001, 'Saved subtitle timing is restored on the next offline playback');
  await click('Close');
  state.noSubscriptions = true;
  root.unmount(); root = createRoot(document.getElementById('root')!); root.render(view());
  await click('Downloads (1)'); await click('Play offline'); await caption();
  assert(document.querySelector('video') && !calls.slice(calls.findLastIndex(c => c.cmd === 'list_subscriptions')).some(c => c.cmd === 'resolve_vod_stream'), 'Offline library remains playable after reopening the screen with no subscriptions');
  await click('Close');
  await click('Remove'); await click('Delete saved file');
  assert(downloads.length === 0, 'Offline files can be removed without contacting the provider');
  state.noSubscriptions = false; state.offline = false;
  root.unmount(); root = createRoot(document.getElementById('root')!); root.render(view());
  await click('Test category');
  await until(() => Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('Test Movie')), 'catalogue');
  const titleSearch = document.querySelector('[aria-label="Search titles"]') as HTMLInputElement;
  value(titleSearch, 'Wanted');
  await until(() => document.body.textContent?.includes('Wanted movie on a later page'), 'global search result');
  const searched = calls.filter(c => c.cmd === 'vod_items' && c.args.search === 'Wanted').at(-1)!;
  assert(searched.args.categoryId === '*' && searched.args.page === 1, 'Title search asks the provider for all categories and finds titles beyond the initially loaded page');
  await click('Load more');
  await until(() => document.body.textContent?.includes('Wanted second result'), 'more search results');
  assert(calls.filter(c => c.cmd === 'vod_items' && c.args.search === 'Wanted').at(-1)?.args.page === 11, 'Search pagination follows the server cursor instead of repeating or skipping scanned pages');
  await click('Clear');
  await until(() => document.body.textContent?.includes('Test Movie'), 'cleared search');
  assert(calls.filter(c => c.cmd === 'vod_items').at(-1)?.args.categoryId === '1', 'Clearing the title search restores the selected category');
  value(titleSearch, 'empty batch');
  await until(() => button('Load more') && document.body.textContent?.includes('No matching titles in this batch'), 'empty search batch');
  await click('Load more');
  await until(() => document.body.textContent?.includes('empty batch found later'), 'match after empty batch');
  assert(true, 'Search can continue after an empty filtered portal page');
  value(titleSearch, 'slow');
  await until(() => calls.some(c => c.cmd === 'vod_items' && c.args.search === 'slow'), 'slow search started');
  value(titleSearch, 'absent');
  await until(() => document.body.textContent?.includes('No titles match your search'), 'new search');
  await wait(1300);
  assert(!document.body.textContent?.includes('Stale slow result'), 'Late responses from an older search do not overwrite the current results');
  // Year filter: a complete list first, then a paginated portal catalogue.
  const yearSelect = document.querySelector<HTMLSelectElement>('[aria-label="Filter by year"]')!;
  const pickYear = async (text: string) => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(yearSelect, text);
    yearSelect.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(120);
  };
  value(titleSearch, ''); await until(() => document.body.textContent?.includes('Test Movie'), 'catalogue for years');
  const offered = Array.from(yearSelect.options).map(o => o.value).join();
  assert(offered === ',2026', 'Complete lists offer only the years they contain');
  await pickYear('2026');
  assert(document.body.textContent?.includes('Test Movie'), 'Year keeps its titles');
  state.years = true;
  const pagesRead = () => calls.filter(c => c.cmd === 'vod_items' && c.args.search === 'years').map(c => Number(c.args.page));
  await pickYear('');
  value(titleSearch, 'years');
  await until(() => document.body.textContent?.includes('Recent film 1'), 'portal page');
  await pickYear('1968');
  await until(() => document.body.textContent?.includes('Rare old film (1968)'), 'year on a later portal page');
  await wait(600);
  assert(!document.body.textContent?.includes('Recent film'), 'Year filter hides other years');
  assert(Math.max(...pagesRead()) === 11, 'Year filter reads at most ten further portal pages by itself');
  await click('Load more'); await wait(600);
  assert(Math.max(...pagesRead()) === 21 && new Set(pagesRead()).size === 21, 'Load more reads one more bounded batch without skipping pages');
  testWindow.subtitleTest = { ok: true, checks };
}
run().catch(error => { testWindow.subtitleTest = { ok: false, error: String(error), checks }; console.error(error); });
