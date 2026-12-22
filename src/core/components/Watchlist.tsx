import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Bookmark, BookmarkCheck, BookmarkPlus } from 'lucide-react';
import type { VodItem } from '../types';
import { matches, readList, syncFailed, toggleTitle, watchlistEvent, watchlistKey } from '../watchlist';

export function useWatchlist(subscriptionId: number | null | '') {
  const key = subscriptionId ? watchlistKey(subscriptionId) : '';
  const [visible, setVisible] = useState(false);
  const [revision, setRevision] = useState(0);
  const [failedKey, setFailedKey] = useState('');
  useEffect(() => {
    const refresh = (event: Event) => {
      if ((event as CustomEvent).detail === key) setRevision(value => value + 1);
    };
    window.addEventListener(watchlistEvent, refresh);
    return () => window.removeEventListener(watchlistEvent, refresh);
  }, [key]);
  const items = useMemo(() => {
    try { return key ? readList(key).items : []; }
    catch { return null; }
  }, [key, revision]);

  function toggle(item: VodItem) {
    if (!key) return;
    try {
      toggleTitle(key, item);
      setFailedKey('');
    } catch {
      setFailedKey(key);
    }
  }

  return { visible: visible && !!key, setVisible, items: items ?? [], toggle,
    error: !items ? 'Could not read the watchlist.' : key && failedKey === key ? 'Could not save changes on this device.' :
      syncFailed(key) ? 'Watchlist sync failed. Changes are saved locally and will retry automatically.' : '' };
}

type List = ReturnType<typeof useWatchlist>;

export function WatchlistButton({ list, item }: { list: List; item: VodItem }) {
  const saved = list.items.some(entry => matches(entry, item));
  return (
    <div className="mt-2">
      <button type="button" className="btn-secondary" onClick={() => list.toggle(item)}>
        {saved ? <BookmarkCheck size={17} className="text-cyan-400" /> : <BookmarkPlus size={17} />}
        {saved ? 'Remove from watchlist' : 'Add to watchlist'}
      </button>
      {list.error && <p role="alert" className="mt-1 text-sm text-red-400">{list.error}</p>}
    </div>
  );
}

export function Watchlist({ list, children }: { list: List; children: (items: VodItem[], query: string) => ReactNode }) {
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const results = list.items.filter(item => item.name.toLowerCase().includes(query));
  return (
    <>
      <div className="flex items-center gap-2 p-3">
        <Bookmark size={18} className="shrink-0 text-cyan-400" />
        <h2 className="font-bold">Watchlist</h2>
        <input type="search" value={search} onChange={event => setSearch(event.target.value)}
          className="min-w-0 flex-1 rounded-xl border border-white/10 bg-slate-900 px-3 py-2 text-sm light:border-slate-200 light:bg-white"
          aria-label="Search watchlist" placeholder="Search watchlist" />
      </div>
      {list.error && <p role="alert" className="p-3 text-red-400">{list.error}</p>}
      {results.length ? children(results, query) : !list.error && (
        <p className="p-6 text-center text-sm text-slate-400">
          {list.items.length ? 'No matching titles.' : 'Your watchlist is empty. Open a movie or series and choose “Add to watchlist”.'}
        </p>
      )}
    </>
  );
}
