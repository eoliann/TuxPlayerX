import { api } from './api';
import type { SubtitleFile } from './subtitles';

const KEY = 'tuxplayerx.vodSubtitles';
const LIMIT = 500;
type Saved = { id: string; label: string; delay: number; updatedAt: number };

function read(): Record<string, Saved> {
  try {
    const data = JSON.parse(window.localStorage.getItem(KEY) || '{}');
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch { return {}; }
}

/** Remembers the external subtitle of a movie or episode (see progressKey); null forgets it. */
export function rememberSubtitle(key: string, file: SubtitleFile | null, label: string, delay: number) {
  const all = read();
  if (file) all[key] = { id: file.id, label, delay, updatedAt: Date.now() };
  else delete all[key];
  const recent = Object.entries(all).sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, LIMIT);
  try { window.localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(recent))); }
  catch { /* playback continues when local storage is full or disabled */ }
}

/** Reopens the remembered subtitle from this device's cache. Never uses a subtitle service. */
export async function recallSubtitle(key: string): Promise<{ subtitle: SubtitleFile; label: string; delay: number } | null> {
  const saved = read()[key];
  if (!saved?.id) return null;
  try {
    const subtitle = await api.subtitleCached(saved.id);
    return { subtitle, label: saved.label || '', delay: Number.isFinite(saved.delay) ? saved.delay : 0 };
  } catch { return null; } // the system may clear cached files
}
