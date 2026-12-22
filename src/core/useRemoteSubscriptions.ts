import { useEffect, useRef } from 'react';
import { listen } from '@tauri-apps/api/event';
import { syncWatchlists, type WatchlistLink } from './watchlist';
import { isTauriRuntime } from './api';

export function useRemoteSubscriptions(onChanged: () => void) {
  const callback = useRef(onChanged); callback.current = onChanged;
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const subscription = listen('remote-subscriptions-updated', () => { if (active) callback.current(); }).catch(() => undefined);
    const lists = listen<WatchlistLink[]>('remote-watchlists', event => {
      if (active) syncWatchlists(event.payload);
    }).catch(() => undefined);
    return () => {
      active = false;
      syncWatchlists([]);
      void lists.then(unlisten => unlisten?.());
      void subscription.then(unlisten => unlisten?.());
    };
  }, []);
}
