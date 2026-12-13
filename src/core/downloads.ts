import type { VodPlayRequest, DirectStream } from './types';
import type { SubtitleContext, SubtitleFile } from './subtitles';

export interface DownloadEntry {
  id: string;
  title: string;
  sourceKey: string;
  context: SubtitleContext;
  status: 'downloading' | 'cancelling' | 'complete' | 'failed' | 'cancelled';
  bytes: number;
  totalBytes: number | null;
  extension: string;
  createdAt: number;
  error: string | null;
  subtitleId: string | null;
  subtitleLabel: string;
  subtitleDelay: number;
}
export interface DownloadPlayback { stream: DirectStream; entry: DownloadEntry; subtitle: SubtitleFile | null }
export interface DownloadRequest {
  subscriptionId: number;
  request: VodPlayRequest;
  title: string;
  context: SubtitleContext;
  subtitleId: string | null;
  subtitleLabel: string;
  subtitleDelay: number;
}
export function downloadSourceKey(subscriptionId: number, request: VodPlayRequest): string {
  return `${subscriptionId}|${request.kind}|${request.id}|${request.episodeNumber ?? ''}`;
}
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const power = Math.min(3, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** power).toFixed(power < 2 ? 0 : 1)} ${units[power]}`;
}
