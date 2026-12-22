export interface SubtitleFile { id: string; content: string }
export interface SubtitleStatus { configured: boolean; loggedIn: boolean; subdl?: boolean; subsro?: boolean }
export interface SubtitleResult {
  fileId: number | string;
  title?: string;
  year?: number;
  name: string;
  release: string;
  language: string;
  downloads?: number;
  hearingImpaired: boolean;
}
export interface SubtitleSearch { items: SubtitleResult[]; totalPages: number }
export interface SubtitleContext { query: string; season?: number; episode?: number }
export function subtitleDefaults(context: SubtitleContext) {
  let query = context.query.trim().replace(/^(?:(?:RO|EN|UK|US|FHD|HD|4K)\s*[:|]\s*|\[(?:RO|EN|HD|FHD|4K)\]\s*)+/i, '');
  const match = /\b(?:s(\d{1,3})[ ._-]*e(\d{1,4})|(\d{1,2})x(\d{1,3}))\b/i.exec(query);
  if (match && match.index > 0) query = query.slice(0, match.index);
  query = query.replace(/[ ._(-]+(?:2160p|1080[pi]|720p|480p|4k|uhd|fhd|blu-?ray|web[ .-]?(?:dl|rip)|hdtv|x26[45]|hevc)\b.*/i, '').trim();
  const year = /[ ._([]+((?:18|19|20)\d{2})[)\]]?$/.exec(query);
  if (year && year.index > 0) query = query.slice(0, year.index);
  query = query.replace(/[._]+/g, ' ').replace(/[\s-]+$/, '').replace(/\s+/g, ' ');
  return {
    query: query || context.query,
    year: year && year.index > 0 ? year[1] : '',
    season: context.season ?? (match ? Number(match[1] || match[3]) : undefined),
    episode: context.episode ?? (match ? Number(match[2] || match[4]) : undefined),
  };
}

export function rankSubtitles(items: SubtitleResult[], query: string, year: string) {
  const clean = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const title = clean(query);
  const seen = new Set<number | string>();
  return items.filter(item => {
    if (seen.has(item.fileId)) return false;
    seen.add(item.fileId);
    return true;
  }).map(item => {
    const release = clean(item.release + ' ' + item.name);
    const exact = clean(item.title || '') === title || release.startsWith(title + ' ');
    const date = year && (String(item.year) === year || release.split(' ').includes(year));
    return { item, score: (exact ? 4 : 0) + (date ? 2 : 0) };
  }).sort((a,b) => b.score - a.score).map(row => row.item);
}

export interface SubtitleCue { start: number; end: number; text: string }
export const MAX_SUBTITLE_BYTES = 4 * 1024 * 1024;

function seconds(value: string): number {
  const m = /^(\d{1,3}):([0-5]\d):([0-5]\d)[,.](\d{3})$/.exec(value);
  if (!m) return NaN;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
}

/** Treat subtitle text as text; only timing data is interpreted. */
export function parseSrt(content: string): SubtitleCue[] {
  if (new TextEncoder().encode(content).length > MAX_SUBTITLE_BYTES || content.includes('\0')) throw new Error('Choose an SRT file under 4 MB.');
  const blocks = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim().split(/\n[ \t]*\n/);
  const cues: SubtitleCue[] = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    if (/^\d+$/.test(lines[0].trim())) lines.shift();
    const match = /^(\S+)\s+-->\s+(\S+)(?:\s+.*)?$/.exec(lines.shift()?.trim() || '');
    if (!match) continue;
    const start = seconds(match[1]);
    const end = seconds(match[2]);
    const text = lines.join('\n').replace(/<[^>]*>/g, '').trim();
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && text) cues.push({ start, end, text });
  }
  if (!cues.length) throw new Error('No valid SRT captions found. Check the subtitle format.');
  return cues;
}

function timestamp(seconds: number): string {
  const ms = Math.round(Math.max(0, seconds) * 1000);
  return `${String(Math.floor(ms / 3600000)).padStart(2, '0')}:${String(Math.floor(ms / 60000) % 60).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
}

export function srtToVtt(content: string, delay = 0): string {
  return 'WEBVTT\n\n' + parseSrt(content).filter(c => c.end + delay > 0).map(c => {
    const text = c.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `${timestamp(c.start + delay)} --> ${timestamp(c.end + delay)}\n${text}\n`;
  }).join('\n');
}

/** Old Romanian SRT files often use Windows-1250 rather than UTF-8. */
export function decodeSrt(bytes: ArrayBuffer): string {
  const data = new Uint8Array(bytes);
  if (data.length > MAX_SUBTITLE_BYTES) throw new Error('Choose an SRT file under 4 MB.');
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder('utf-16le').decode(data);
  if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder('utf-16be').decode(data);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(data); }
  catch { return new TextDecoder('windows-1250').decode(data); }
}
