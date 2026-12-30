import { invoke } from '@tauri-apps/api/core';
import type { RemoteStatus } from './remote';
import type { SubtitleFile, SubtitleStatus, SubtitleSearch, SubtitleContext } from './subtitles';
import type { StorageArea, StorageCleared, StorageInfo } from './storage';
import type { DownloadEntry, DownloadPlayback, DownloadRequest } from './downloads';
import {
  Channel, ChannelLoadResult, EpgChannelKey, EpgGridItem, EpgNow, EpgProgram, ImportSummary, SeriesInfo, Subscription, SubscriptionInfo,
  AppSettings, AppInfo, DirectStream, StreamHeaders, VodCategory, VodDetails, VodItem, VodKind, VodPage, VodPlayRequest,
  UpdateInfo,
} from './types';

export const api = {
  remoteStatus: () => invoke<RemoteStatus>('remote_status'),
  remotePairStart: (portalUrl: string, deviceName: string) => invoke<RemoteStatus>('remote_pair_start', { portalUrl, deviceName }),
  remoteSync: () => invoke<number>('remote_sync'),
  remoteDisconnect: () => invoke<void>('remote_disconnect'),
  downloadList: () => invoke<DownloadEntry[]>('download_list'),
  downloadStart: (request: DownloadRequest) => invoke<DownloadEntry>('download_start', { ...request }),
  downloadCancel: (id: string) => invoke<void>('download_cancel', { id }),
  downloadDelete: (id: string) => invoke<void>('download_delete', { id }),
  downloadPlay: (id: string) => invoke<DownloadPlayback>('download_play', { id }),
  downloadSetSubtitle: (id: string, subtitleId: string | null, label: string, delay: number) => invoke<void>('download_set_subtitle', { id, subtitleId, label, delay }),
  storageInfo: () => invoke<StorageInfo>('storage_info'),
  storageOpen: (area: StorageArea) => invoke<void>('storage_open', { area }),
  storageClear: (area: StorageArea) => invoke<StorageCleared>('storage_clear', { area }),
  subtitleStatus: () => invoke<SubtitleStatus>('subtitle_status'),
  subtitleSaveKey: (key: string, provider = 'OpenSubtitles') => invoke<void>('subtitle_save_key', { key, provider }),
  subtitleLogin: (username: string, password: string) => invoke<void>('subtitle_login', { username, password }),
  subtitleLogout: () => invoke<void>('subtitle_logout'),
  subtitleSearch: (context: SubtitleContext, language: string, provider = 'OpenSubtitles', year?: number) => invoke<SubtitleSearch>('subtitle_search', { ...context, language, provider, year: year ?? null, season: context.season ?? null, episode: context.episode ?? null }),
  sourceDownload: (path: string, season?: number, episode?: number) => invoke<ArrayBuffer>('source_download', { path, season: season ?? null, episode: episode ?? null }),
  subtitleDownload: (fileId: number) => invoke<SubtitleFile>('subtitle_download', { fileId }),
  subtitleImport: (content: string) => invoke<SubtitleFile>('subtitle_import', { content }),
  subtitleCached: (id: string) => invoke<SubtitleFile>('subtitle_cached', { id }),
  appInfo: () => invoke<AppInfo>('app_info'),
  currentPlatform: () => invoke<string>('current_platform'),
  listSubscriptions: () => invoke<Subscription[]>('list_subscriptions'),
  saveSubscription: (subscription: Subscription) => invoke<number>('save_subscription', { subscription }),
  deleteSubscription: (id: number) => invoke<void>('delete_subscription', { id }),
  setDefaultSubscription: (id: number) => invoke<void>('set_default_subscription', { id }),
  getDefaultSubscription: () => invoke<Subscription | null>('get_default_subscription'),
  refreshSubscriptionInfo: (id: number) => invoke<SubscriptionInfo>('refresh_subscription_info', { id }),
  loadChannels: (id: number, force = false) => invoke<ChannelLoadResult>('load_channels', { id, force }),
  loadEpgPrograms: (channel: Channel, force = false) => invoke<EpgProgram[]>('load_epg_programs', { channel, force }),
  loadEpgNow: (channels: EpgChannelKey[]) => invoke<Record<string, EpgNow>>('load_epg_now', { channels }),
  loadEpgGrid: (channels: EpgChannelKey[], from: number, to: number) =>
    invoke<Record<string, EpgGridItem[]>>('load_epg_grid', { channels, from, to }),
  resolveCatchupStream: (channel: Channel, start: number, stop: number) => invoke<string>('resolve_catchup_stream', { channel, start, stop }),
  vodCategories: (subscriptionId: number, kind: VodKind) => invoke<VodCategory[]>('vod_categories', { subscriptionId, kind }),
  vodItems: (subscriptionId: number, kind: VodKind, categoryId: string, page = 1, force = false, search = '') =>
    invoke<VodPage>('vod_items', { subscriptionId, kind, categoryId, page, force, search }),
  vodDetails: (subscriptionId: number, item: VodItem) => invoke<VodDetails>('vod_details', { subscriptionId, item }),
  seriesInfo: (subscriptionId: number, item: VodItem) => invoke<SeriesInfo>('series_info', { subscriptionId, item }),
  resolveVodStream: (subscriptionId: number, request: VodPlayRequest) => invoke<string>('resolve_vod_stream', { subscriptionId, request }),
  listFavorites: (subscriptionId: number) => invoke<string[]>('list_favorites', { subscriptionId }),
  toggleFavorite: (subscriptionId: number, channelId: string) => invoke<boolean>('toggle_favorite', { subscriptionId, channelId }),
  listRecents: (subscriptionId: number) => invoke<string[]>('list_recents', { subscriptionId }),
  recordRecent: (subscriptionId: number, channelId: string) => invoke<void>('record_recent', { subscriptionId, channelId }),
  resolveChannelStream: (subscriptionId: number, channel: Channel) =>
    invoke<string>('resolve_channel_stream', { subscriptionId, channel }),
  getSettings: () => invoke<AppSettings>('get_settings'),
  saveSettings: (settings: AppSettings) => invoke<void>('save_settings', { settings }),
  openPipWindow: (url: string, title: string) => invoke<void>('open_pip_window', { url, title }),
  closePipWindow: () => invoke<void>('close_pip_window'),
  openExternalPlayer: (url: string, headers: StreamHeaders = {}, subtitleId?: string, subtitleDelay = 0) =>
    invoke<void>('open_external_player', { url, userAgent: headers.userAgent ?? null, referrer: headers.referrer ?? null, subtitleId: subtitleId ?? null, subtitleDelay }),
  openDetachedExternalPlayer: (url: string, headers: StreamHeaders = {}) =>
    invoke<void>('open_detached_external_player', { url, userAgent: headers.userAgent ?? null, referrer: headers.referrer ?? null }),
  startVlcBridge: (url: string, transcode = false, headers: StreamHeaders = {}) =>
    invoke<string>('start_vlc_bridge', { url, transcode, userAgent: headers.userAgent ?? null, referrer: headers.referrer ?? null }),
  prepareDirectStream: (url: string, headers: StreamHeaders = {}) =>
    invoke<DirectStream>('prepare_direct_stream', { url, userAgent: headers.userAgent ?? null, referrer: headers.referrer ?? null }),
  stopVlcBridge: () => invoke<void>('stop_vlc_bridge'),
  stopExternalPlayer: () => invoke<void>('stop_external_player'),
  shutdownPlayback: () => invoke<void>('shutdown_playback'),
  openUrl: async (url: string) => {
    // Android: the activity opens links through an Intent (TuxExternal); the desktop opener has no browser there.
    const android = (window as Window & { TuxExternal?: { open: (url: string) => boolean } }).TuxExternal;
    if (android) {
      if (!android.open(url)) throw new Error('Could not open the link.');
      return;
    }
    await invoke<void>('open_url', { url });
  },
  checkForUpdate: () => invoke<UpdateInfo>('check_for_update'),
  /** Writes the backup (it contains passwords) to a path the user picked in the save dialog. */
  exportBackup: (path: string) => invoke<string>('export_backup', { path }),
  revealBackup: (path: string) => invoke<void>('reveal_backup', { path }),
  importPlaylistFile: (name: string, content: string) => invoke<string>('import_playlist_file', { name, content }),
  importBackup: (content: string) => invoke<ImportSummary>('import_backup', { content }),
};

export function isTauriRuntime(): boolean {
  return '__TAURI_INTERNALS__' in window;
}
