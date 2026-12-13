import { useEffect, useRef } from 'react';
import { listen } from '@tauri-apps/api/event';
import { isTauriRuntime } from './api';

export function useRemoteSubscriptions(onChanged: () => void) {
  const callback = useRef(onChanged); callback.current = onChanged;
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const subscription = listen('remote-subscriptions-updated', () => { if (active) callback.current(); }).catch(() => undefined);
    return () => { active = false; void subscription.then(unlisten => unlisten?.()); };
  }, []);
}
