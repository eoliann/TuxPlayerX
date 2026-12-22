import { invoke } from '@tauri-apps/api/core';
import type { WatchlistLink } from './watchlist';

const PROGRESS_KEY = 'tuxplayerx.vodProgress';
export const progressEvent = 'tpx-progress-changed';
type Position = { time: number; duration: number; updatedAt: number };
type Point = Position & { key: string };
export type ProgressMap = Record<string, Position>;
type Stored = Record<string, Position & { synced?: boolean }>;
const links = new Map<number, WatchlistLink>();
const revisions = new Map<string, number>();
const busy = new Set<number>();
const queued = new Set<number>();

function read(): Stored {
  const data = JSON.parse(window.localStorage.getItem(PROGRESS_KEY) || '{}');
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  return Object.fromEntries(Object.entries(data as Stored).filter(([, p]) =>
    Number.isFinite(p?.time) && p.time >= 0 && Number.isFinite(p.duration) && p.duration > 0 &&
    Number.isSafeInteger(p.updatedAt) && p.updatedAt > 0));
}

function write(all: Stored) {
  const recent = Object.entries(all).sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, 200);
  window.localStorage.setItem(PROGRESS_KEY, JSON.stringify(Object.fromEntries(recent)));
  window.dispatchEvent(new Event(progressEvent));
}

export function loadProgress(): ProgressMap {
  try {
    return Object.fromEntries(Object.entries(read()).filter(([, p]) => p.time > 0));
  } catch { return {}; }
}

export function saveProgress(key: string, time: number, duration: number, flush = false) {
  if (!Number.isFinite(time) || time <= 0 || !Number.isFinite(duration) || duration <= 0) return;
  try {
    const all = read();
    // Never erase a valid resume point during initial buffering. Keep completion markers for offline peers.
    if (time >= 30 || time > duration * 0.95) {
      const position = time > duration * 0.95 ? 0 : time;
      if (all[key]?.time !== position || all[key]?.duration !== duration) {
        all[key] = { time: position, duration, updatedAt: Date.now() };
        write(all);
      }
    }
    if (flush) void syncLine(Number(key.split('|', 1)[0]));
  } catch {
    // Playback must remain available when local storage is full or disabled.
  }
}

function pending(all: Stored, prefix: string) {
  const changes: Point[] = [];
  let size = 0;
  const encoder = new TextEncoder();
  for (const [localKey, point] of Object.entries(all)) {
    if (!localKey.startsWith(prefix) || point.synced) continue;
    const key = localKey.slice(prefix.length);
    if (!/^(?:movie\|[^|\x00-\x1f]+\||episode\|[^|\x00-\x1f]+\|\d*)$/.test(key) ||
        encoder.encode(key).length > 512 || point.updatedAt > Date.now() + 300000) continue;
    const { time, duration, updatedAt } = point;
    const entry = { key, time, duration, updatedAt };
    size += encoder.encode(JSON.stringify(entry)).length + 1;
    if (size > 15000 || changes.length === 40) break;
    changes.push(entry);
  }
  return changes;
}

async function syncLine(subscriptionId: number) {
  const link = links.get(subscriptionId);
  if (!link || link.progressRevision == null) return;
  if (busy.has(subscriptionId)) { queued.add(subscriptionId); return; }
  const { commandId, progressRevision } = link;
  const prefix = `${subscriptionId}|`;
  busy.add(subscriptionId);
  try {
    const changes = pending(read(), prefix);
    if (!changes.length && (revisions.get(commandId) ?? 0) === progressRevision) return;
    const result = await invoke<{ revision: number; points: Point[] }>('remote_progress', {
      subscriptionId, commandId, changes,
    });
    if (links.get(subscriptionId)?.commandId !== commandId) return;
    // A local seek may have happened while the request was in flight.
    const all = read();
    for (const sent of changes) {
      const local = all[prefix + sent.key];
      if (local?.updatedAt === sent.updatedAt) local.synced = true;
    }
    for (const { key, time, duration, updatedAt } of result.points) {
      const id = prefix + key;
      if (!all[id] || all[id].updatedAt <= updatedAt) all[id] = { time, duration, updatedAt, synced: true };
    }
    write(all);
    revisions.set(commandId, result.revision);
    if (links.get(subscriptionId) === link) link.progressRevision = result.revision;
    if (pending(all, prefix).length) queued.add(subscriptionId);
  } catch {
    // Keep unsent points on disk and retry on the next authenticated portal poll.
  } finally {
    busy.delete(subscriptionId);
    if (queued.delete(subscriptionId)) window.setTimeout(() => void syncLine(subscriptionId), 250);
  }
}

export function syncProgress(deliveries: WatchlistLink[]) {
  links.clear();
  if (!deliveries.length) revisions.clear();
  for (const link of deliveries) {
    if (link.progressRevision == null) continue;
    links.set(link.subscriptionId, { ...link });
    void syncLine(link.subscriptionId);
  }
}

export const formatClock = (seconds: number) => {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};

/** Identifies a movie or episode of a subscription in the resume map. */
export function progressKey(subscriptionId: number | string, kind: 'movie' | 'episode', id: string, episodeNumber?: number | null) {
  return `${subscriptionId}|${kind}|${id}|${episodeNumber ?? ''}`;
}
