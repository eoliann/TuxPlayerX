import { invoke } from '@tauri-apps/api/core';
import type { VodItem } from './types';

export type WatchlistLink = { commandId: string; subscriptionId: number; revision: number; progressRevision?: number };
type Change = { token: string; kind: VodItem['kind']; id: string; remove: boolean };
type Snapshot = { items: VodItem[]; revision: number };
type LocalList = Snapshot & { pending: Change[] };
type Identity = Pick<VodItem, 'kind' | 'id'>;

export const watchlistKey = (id: number) => `tuxplayerx.watchlist.v1.${id}`;
export const matches = (a: Identity, b: Identity) => a.kind === b.kind && a.id === b.id;
export const watchlistEvent = 'tpx-watchlist-change';
const links = new Map<string, WatchlistLink>();
const syncing = new Set<string>();
const failed = new Set<string>();
export const syncFailed = (key: string) => failed.has(key);

function change({ kind, id }: Identity, remove: boolean): Change {
  const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  return { token, kind, id, remove };
}

export function readList(key: string): LocalList {
  const value = JSON.parse(localStorage.getItem(key) ?? '[]');
  const items = Array.isArray(value) ? value : value?.items;
  if (!Array.isArray(items) || !items.every(item => typeof item?.id === 'string' &&
    typeof item.name === 'string' && (item.kind === 'movie' || item.kind === 'series'))) throw Error('Invalid watchlist');
  // Older devices stored a newest-first array. Merge it once with any titles already on the portal.
  if (Array.isArray(value)) return { items, revision: 0, pending: items.slice().reverse().map(item => change(item, false)) };
  if (!Array.isArray(value.pending) || !Number.isSafeInteger(value.revision)) throw Error('Invalid sync state');
  return value;
}

function notify(key: string) {
  window.dispatchEvent(new CustomEvent(watchlistEvent, { detail: key }));
}

export function toggleTitle(key: string, item: VodItem) {
  const list = readList(key);
  const remove = list.items.some(entry => matches(entry, item));
  list.items = remove ? list.items.filter(entry => !matches(entry, item)) : [item, ...list.items];
  list.pending = [...list.pending.filter(entry => !matches(entry, item)), change(item, remove)];
  localStorage.setItem(key, JSON.stringify(list));
  notify(key);
  void syncList(key);
}

function batch(list: LocalList) {
  const result = [];
  let size = 0;
  for (const edit of list.pending.slice(0, 40)) {
    const source = list.items.find(item => matches(item, edit));
    const { id, kind, token, remove } = edit;
    // Keep provider playback metadata for MAC portals, but leave plots and unrelated fields on-device.
    const item = remove ? { id, kind, name: '' } : {
      id, kind, name: source?.name, year: source?.year, rating: source?.rating,
      extension: source?.extension, cmd: source?.cmd, episodes: source?.episodes,
      poster: /^https?:\/\//i.test(source?.poster ?? '') ? source?.poster : undefined,
    };
    const operation = { token, remove, item };
    size += new TextEncoder().encode(JSON.stringify(operation)).length + 1;
    if (size > 16000 && result.length) break;
    result.push(operation);
  }
  return result;
}

async function syncList(key: string) {
  const link = links.get(key);
  if (!link || syncing.has(key)) return;
  syncing.add(key);
  try {
    const list = readList(key);
    if (!list.pending.length && list.revision === link.revision && !failed.has(key)) return;
    // Persist migration tokens before sending so a lost response can be retried safely.
    if (list.pending.length) localStorage.setItem(key, JSON.stringify(list));
    const changes = batch(list);
    const { commandId, subscriptionId } = link;
    const remote = await invoke<Snapshot>('remote_watchlist', { commandId, subscriptionId, changes });
    if (links.get(key)?.commandId !== commandId) return;
    // Local edits made during the request take precedence until individually acknowledged.
    const latest = readList(key);
    const pending = latest.pending.filter(edit => !changes.some(sent => sent.token === edit.token));
    const items = remote.items.filter(item => !pending.some(edit => matches(item, edit)))
      .map(item => latest.items.find(local => matches(local, item)) ?? item);
    const unsent = latest.items.filter(item => pending.some(edit => !edit.remove && matches(edit, item)));
    localStorage.setItem(key, JSON.stringify({ items: [...unsent, ...items], revision: remote.revision, pending }));
    links.set(key, { ...link, revision: remote.revision });
    failed.delete(key);
    notify(key);
    if (pending.length) window.setTimeout(() => void syncList(key), 250);
  } catch {
    if (links.get(key)?.commandId !== link.commandId) return;
    failed.add(key);
    notify(key);
  } finally {
    syncing.delete(key);
  }
}

export function syncWatchlists(deliveries: WatchlistLink[]) {
  links.clear();
  for (const key of failed) {
    if (!deliveries.some(link => watchlistKey(link.subscriptionId) === key)) {
      failed.delete(key);
      notify(key);
    }
  }
  for (const link of deliveries) {
    const key = watchlistKey(link.subscriptionId);
    links.set(key, link);
    void syncList(key);
  }
}
