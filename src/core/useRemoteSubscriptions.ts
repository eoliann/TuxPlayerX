import { useEffect, useRef } from 'react';
import { listen } from '@tauri-apps/api/event';
import { syncWatchlists, type WatchlistLink } from './watchlist';
import { syncWatched } from './watched';
import { syncProgress } from './vodProgress';
import { api, isTauriRuntime } from './api';

export function useRemoteSubscriptions(onChanged: () => void) {
  const callback = useRef(onChanged); callback.current = onChanged;
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const subscription = listen('remote-subscriptions-updated', () => { if (active) callback.current(); }).catch(() => undefined);
    const watched = listen<Parameters<typeof syncWatched>[0]>('remote-watched', event => {
      if (active) syncWatched(event.payload);
    }).catch(() => undefined);
    const lists = listen<WatchlistLink[]>('remote-watchlists', event => {
      if (!active) return;
      syncWatchlists(event.payload);
      syncProgress(event.payload);
    }).catch(() => undefined);
    const refresh = () => {
      if (active && document.visibilityState === 'visible') void api.remoteSync().catch(() => undefined);
    };
    void Promise.all([lists, watched]).then(refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', refresh);
      syncWatchlists([]);
      syncProgress([]);
      void watched.then(unlisten => unlisten?.());
      void lists.then(unlisten => unlisten?.());
      void subscription.then(unlisten => unlisten?.());
    };
  }, []);
}
