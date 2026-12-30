export type StorageArea = 'subtitles' | 'videos';
export interface StorageUsage { files: number; bytes: number; path: string }
export type StorageInfo = Record<StorageArea, StorageUsage>;
/** `kept`: running downloads and files that could not be deleted. */
export interface StorageCleared { removed: number; kept: number }
