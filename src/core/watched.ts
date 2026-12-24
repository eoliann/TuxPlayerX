import { invoke } from '@tauri-apps/api/core';
import { subtitleDefaults, type SubtitleContext } from './subtitles';

type Mark = { key: string; updatedAt: number; watched: boolean };
type Link = { scope: string; revision: number };
type Page = { revision: number; items: Mark[]; more: boolean };
type History = { revision: number; marks: Record<string, Mark & { pending?: boolean }> };
const prefix = 'tuxplayerx.watched.';
const listeners = new Set<() => void>();
let link: Link | null = null;
let scope = 'local';
try { scope = window.localStorage.getItem(prefix + 'account') || 'local'; } catch { /* private browsing */ }
let history = read(scope);
let busy = false;

export function watchedKey(context: SubtitleContext) {
  const title = subtitleDefaults(context).query.normalize('NFD').replace(/\p{M}/gu, '')
    .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (!title) return '';
  const { season, episode } = context;
  if (episode == null) return 'movie:' + title;
  if (season == null || !Number.isInteger(season) || season < 0 || !Number.isInteger(episode) || episode < 0) return '';
  return 'episode:' + season + ':' + episode + ':' + title;
}

function read(id: string): History {
  try {
    const saved = JSON.parse(window.localStorage.getItem(prefix + id) || 'null');
    if (saved?.marks && Number.isSafeInteger(saved.revision)) return saved;
  } catch { /* start with an empty cache */ }
  return { revision: 0, marks: {} };
}

function publish() {
  try { window.localStorage.setItem(prefix + scope, JSON.stringify(history)); } catch { /* keep in memory */ }
  listeners.forEach(fn => fn());
}

export function subscribeWatched(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export const isWatched = (key: string) => history.marks[key]?.watched === true;

export function markWatched(key: string, watched: boolean) {
  if (!key || isWatched(key) === watched) return;
  const updatedAt = Math.max(Date.now(), (history.marks[key]?.updatedAt ?? 0) + 1);
  history.marks[key] = { key, watched, updatedAt, pending: true };
  publish();
  void send();
}

export function checkCompletion(context: SubtitleContext, time: number, duration: number) {
  if (Number.isFinite(time) && Number.isFinite(duration) && duration > 0 && time > duration * .95)
    markWatched(watchedKey(context), true);
}

function pending() {
  return Object.values(history.marks).filter(m => m.pending && m.updatedAt <= Date.now() + 300000 &&
    new TextEncoder().encode(m.key).length <= 512).slice(0, 20).map(({ key, watched, updatedAt }) => ({ key, watched, updatedAt }));
}

async function send() {
  if (!link || busy) return;
  const cache = history;
  const changes = pending();
  if (!changes.length && cache.revision === link.revision) return;
  busy = true;
  try {
    const page = await invoke<Page>('remote_watched', { scope, since: cache.revision, changes });
    if (cache !== history || !link) return;
    for (const change of changes) {
      const current = cache.marks[change.key];
      if (current.updatedAt === change.updatedAt) delete current.pending;
    }
    for (const item of page.items) {
      const current = cache.marks[item.key];
      if (!current || current.updatedAt <= item.updatedAt) cache.marks[item.key] = item;
    }
    cache.revision = page.revision;
    link.revision = page.revision;
    publish();
    if (page.more || pending().length) {
      if (page.more) link.revision = -1;
      window.setTimeout(() => void send(), 250);
    }
  } catch { /* retry offline changes on the next poll */ }
  finally {
    busy = false;
    if (cache !== history) void send();
  }
}

export function syncWatched(account: Link | null) {
  link = account && /^[0-9a-f]{32}$/.test(account.scope) ? { ...account } : null;
  const next = link?.scope ?? 'local';
  if (scope !== next) {
    scope = next;
    history = read(scope);
    try { window.localStorage.setItem(prefix + 'account', scope); } catch { /* memory only */ }
    listeners.forEach(fn => fn());
  }
  void send();
}
