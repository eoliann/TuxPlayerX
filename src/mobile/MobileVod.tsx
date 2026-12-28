import { Watched } from '../core/components/Watched';
import { useWatchlist, Watchlist, WatchlistButton } from '../core/components/Watchlist';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ArrowLeft, Bookmark, Clapperboard, Download, Film, Play, RefreshCw, Search, Star, Tv } from 'lucide-react';
import { SeriesEpisode, SeriesInfo, Subscription, VodCategory, VodDetails, VodItem, VodKind, VodPlayRequest } from '../core/types';
import type { SubtitleContext } from '../core/subtitles';
import { type DownloadEntry } from '../core/downloads';
import { DownloadLibrary } from '../core/components/DownloadLibrary';
import { api } from '../core/api';
import { cn } from '../core/utils';
import { useVodProgress } from '../core/useVodProgress';
import { useYearFilter } from '../core/useYearFilter';
import { YearSelect } from '../core/components/YearSelect';
import { formatClock, progressKey } from '../core/vodProgress';
import { recallSubtitle } from '../core/vodSubtitleMemory';
import { useBackHandler } from './useBackHandler';
import { safePadding } from './safeArea';
import { MobileVodPlayer, type VodPlayback } from './MobileVodPlayer';

interface Props {
  reloadToken: number;
  onStatus: (status: string) => void;
}

const ALL_CATEGORIES = '*';
const CARD_MIN_WIDTH = 112;
const CARD_GAP = 10;
/** Text under each poster (title + year). */
const CARD_TEXT_HEIGHT = 44;
const OVERSCAN_ROWS = 2;

/** Movies and series for Xtream subscriptions and MAC portals: categories, poster grid, details and playback. */
export function MobileVod({ reloadToken, onStatus }: Props) {
  const [subscriptions, setSubscriptions] = useState<Subscription[]>([]);
  const [subscriptionId, setSubscriptionId] = useState<number | null>(null);
  const list = useWatchlist(subscriptionId);
  useEffect(() => { setSelected(null); }, [subscriptionId]);
  const [kind, setKind] = useState<VodKind>('movie');
  const [categories, setCategories] = useState<VodCategory[]>([]);
  const [categoryId, setCategoryId] = useState(ALL_CATEGORIES);
  const [items, setItems] = useState<VodItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [nextPage, setNextPage] = useState(2);
  const [library, setLibrary] = useState(false);
  const [downloads, setDownloads] = useState<DownloadEntry[]>([]);
  const [downloadError, setDownloadError] = useState('');
  const [busy, setBusy] = useState('');
  useBackHandler(list.visible && !library, () => list.setVisible(false));
  useBackHandler(library, () => setLibrary(false));
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 350);
    return () => window.clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    let active = true;
    let pending = false;
    const poll = async () => {
      if (pending) return;
      pending = true;
      try { const list = await api.downloadList(); if (active) setDownloads(list); }
      catch (error) { if (active) setDownloadError(String(error)); }
      finally { pending = false; }
    };
    void poll();
    const timer = window.setInterval(poll, 1500);
    return () => { active = false; window.clearInterval(timer); };
  }, []);
  const [selected, setSelected] = useState<VodItem | null>(null);
  const [playback, setPlayback] = useState<VodPlayback | null>(null);
  const requestSeq = useRef(0);

  useEffect(() => {
    api.listSubscriptions()
      .then((list) => {
        setSubscriptions(list);
        setSubscriptionId((current) => (current && list.some((sub) => sub.id === current) ? current : (list.find((sub) => sub.isDefault) ?? list[0])?.id ?? null));
      })
      .catch((err) => onStatus(String(err)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadToken]);

  useEffect(() => {
    if (subscriptionId == null) return;
    ++requestSeq.current;
    let active = true;
    setCategories([]);
    setCategoryId(ALL_CATEGORIES);
    setItems([]);
    setHasMore(false);
    setError('');
    api.vodCategories(subscriptionId, kind)
      .then((list) => active && setCategories(list))
      .catch((err) => active && setError(String(err)));
    return () => { active = false; };
  }, [subscriptionId, kind]);

  const loadItems = async (pageNumber: number, force = false) => {
    if (subscriptionId == null) return;
    const seq = ++requestSeq.current;
    setLoading(true);
    setError('');
    try {
      const result = await api.vodItems(subscriptionId, kind, query ? ALL_CATEGORIES : categoryId, pageNumber, force, query);
      if (seq !== requestSeq.current) return;
      setItems((prev) => (pageNumber === 1 ? result.items : [...prev, ...result.items]));
      setHasMore(result.hasMore);
      setNextPage(result.nextPage ?? pageNumber + 1);
    } catch (err) {
      if (seq === requestSeq.current) setError(String(err));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  };

  useEffect(() => {
    if (subscriptionId != null && categories.length > 0) loadItems(1).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categoryId, categories, query]);

  const listKey = `${subscriptionId}|${kind}|${categoryId}|${query}`;
  const yearFilter = useYearFilter({ items, hasMore, paused: loading || Boolean(error), listKey, loadNext: () => { void loadItems(nextPage); } });
  const { filtered, year } = yearFilter;

  const play = async (title: string, request: VodPlayRequest, context: SubtitleContext) => {
    if (subscriptionId == null) return;
    try {
      const url = await api.resolveVodStream(subscriptionId, request);
      const direct = await api.prepareDirectStream(url);
      const key = progressKey(subscriptionId, request.kind, request.id, request.episodeNumber);
      const remembered = await recallSubtitle(key);
      setPlayback({
        title,
        context, request, subscriptionId,
        url: direct.url,
        format: direct.format,
        key,
        subtitle: remembered?.subtitle, subtitleLabel: remembered?.label, subtitleDelay: remembered?.delay,
      });
    } catch (err) {
      onStatus(`Could not start playback: ${String(err)}`);
    }
  };

  const startDownload = async (title: string, request: VodPlayRequest, context: SubtitleContext) => {
    if (subscriptionId == null) return;
    setBusy('start');
    try {
      const entry = await api.downloadStart({ subscriptionId, title, request, context, subtitleId: null, subtitleLabel: '', subtitleDelay: 0 });
      setDownloads(old => [entry, ...old.filter(item => item.id !== entry.id)]);
      onStatus('Download started. Keep TuxPlayerX open until it finishes.');
    } catch (error) { onStatus(String(error)); }
    finally { setBusy(''); }
  };
  const removeDownload = async (id: string, cancel: boolean) => {
    setBusy(id);
    try { await (cancel ? api.downloadCancel(id) : api.downloadDelete(id)); setDownloads(await api.downloadList()); setDownloadError(''); }
    catch (error) { setDownloadError(String(error)); }
    finally { setBusy(''); }
  };
  const playOffline = async (entry: DownloadEntry) => {
    setBusy(entry.id);
    try {
      const saved = await api.downloadPlay(entry.id);
      const remembered = saved.subtitle ? null : await recallSubtitle(entry.sourceKey);
      setPlayback({ title: entry.title, key: entry.sourceKey, context: entry.context, url: saved.stream.url, format: saved.stream.format, downloadId: entry.id, subtitle: saved.subtitle ?? remembered?.subtitle, subtitleLabel: remembered?.label ?? saved.entry.subtitleLabel, subtitleDelay: remembered?.delay ?? saved.entry.subtitleDelay });
    } catch (error) { setDownloadError(String(error)); }
    finally { setBusy(''); }
  };

  if (subscriptions.length === 0 && !library) {
    return <div className="p-8 text-center text-sm text-slate-400">Add a subscription to browse movies and series.<button className="btn-secondary mt-4" onClick={() => setLibrary(true)}>Downloads ({downloads.length})</button></div>;
  }

  return (
    <div className="flex h-full flex-col">
      <div className="m-3 flex shrink-0 flex-wrap gap-2">
        {!library && <button type="button" className="btn-secondary flex-1" aria-pressed={list.visible} onClick={() => list.setVisible(!list.visible)}>
          <Bookmark size={16} fill={list.visible ? 'currentColor' : 'none'} /> Watchlist ({list.items.length})
        </button>}
        <button type="button" className="btn-secondary flex-1" onClick={() => setLibrary(!library)}><Download size={18} /> {library ? 'Back to catalogue' : `Downloads (${downloads.length})`}</button>
      </div>
      {library ? <div className="flex min-h-0 flex-1 p-3"><DownloadLibrary entries={downloads} error={downloadError} busy={busy} onPlay={playOffline} onCancel={id => void removeDownload(id, true)} onDelete={id => void removeDownload(id, false)} /></div> : <>
      <div className="space-y-2 border-b border-white/10 p-3 light:border-slate-200">
        <div className="flex gap-2">
          <select value={subscriptionId ?? ''} onChange={(e) => setSubscriptionId(Number(e.target.value))} className="field min-w-0 flex-1" aria-label="Subscription">
            {subscriptions.map((sub) => (
              <option key={sub.id} value={sub.id}>{sub.name}</option>
            ))}
          </select>
          {!list.visible && <button type="button" onClick={() => loadItems(1, true)} className="btn-secondary shrink-0 px-3" aria-label="Reload from provider">
            <RefreshCw size={18} className={loading ? 'animate-spin' : ''} />
          </button>}
        </div>
        <div className="grid grid-cols-2 gap-2">
          {(['movie', 'series'] as VodKind[]).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => { list.setVisible(false); setKind(value); }}
              className={cn('flex items-center justify-center gap-2 rounded-2xl px-3 py-2.5 text-sm font-black', !list.visible && kind === value ? 'bg-cyan-400 text-slate-950' : 'bg-white/5 light:bg-slate-200')}
            >
              {value === 'movie' ? <Film size={16} /> : <Tv size={16} />} {value === 'movie' ? 'Movies' : 'Series'}
            </button>
          ))}
        </div>
        {!list.visible && <div className="flex gap-2">
          <div className="w-2/5 shrink-0">
            <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className="field" aria-label="Category">
              {categories.length === 0 && <option value={ALL_CATEGORIES}>{error ? 'No categories' : 'Loading...'}</option>}
              {categories.map((category) => (
                <option key={category.id} value={category.id}>{category.name}</option>
              ))}
            </select>
          </div>
          <div className="relative min-w-0 flex-1">
            <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} className="field" style={{ paddingLeft: '2.25rem' }} placeholder={kind === 'movie' ? 'Search movies' : 'Search series'} />
          </div>
        </div>}
        {!list.visible && <YearSelect filter={yearFilter} className="field" />}
      </div>

      {list.visible ? (
        <Watchlist key={subscriptionId} list={list}>
          {(titles, filter) => <PosterGrid showKind subscriptionId={subscriptionId ?? 0} items={titles}
            resetKey={filter} loading={false} onOpen={setSelected} onNearEnd={() => {}} />}
        </Watchlist>
      ) : error ? (
        <div className="grid flex-1 place-items-center p-6 text-center text-sm text-slate-400">
          <div>
            <Clapperboard className="mx-auto mb-3 text-slate-600" size={36} />
            {error}
          </div>
        </div>
      ) : (
        <PosterGrid
          subscriptionId={subscriptionId ?? 0}
          items={filtered}
          resetKey={`${listKey}|${year}`}
          empty={year && items.length > 0 ? (hasMore ? 'No titles from this year yet. Load more to continue searching.' : 'No titles from this year.') : undefined}
          loading={loading}
          onOpen={setSelected}
          onNearEnd={() => {
            // With a year selected, the filter reads further pages itself, in bounded batches.
            if (hasMore && !loading && !year) loadItems(nextPage).catch(() => undefined);
          }}
        />
      )}

      {!list.visible && hasMore && <button className="btn-secondary m-3" disabled={loading} onClick={yearFilter.loadMore}>Load more titles</button>}
      </>}

      {selected && subscriptionId != null && (
        <VodDetailsSheet
          list={list}
          subscriptionId={subscriptionId}
          item={selected}
          onClose={() => setSelected(null)}
          onPlay={play}
          onDownload={startDownload}
          downloading={Boolean(busy)}
        />
      )}

      {playback && <MobileVodPlayer key={playback.key} playback={playback} onClose={() => setPlayback(null)} onStatus={onStatus} />}
    </div>
  );
}

interface PosterGridProps {
  subscriptionId: number;
  items: VodItem[];
  resetKey: string;
  loading: boolean;
  empty?: string;
  showKind?: boolean;
  onOpen: (item: VodItem) => void;
  onNearEnd: () => void;
}

/** Poster grid that only renders the rows on screen (providers can list tens of thousands of titles). */
function PosterGrid({ showKind, subscriptionId, items, resetKey, loading, empty = 'No titles in this category.', onOpen, onNearEnd }: PosterGridProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 360, height: 600 });
  const [scrollTop, setScrollTop] = useState(0);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setSize({ width: element.clientWidth, height: element.clientHeight }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (ref.current) ref.current.scrollTop = 0;
    setScrollTop(0);
  }, [resetKey]);

  const innerWidth = Math.max(0, size.width - 16);
  const columns = Math.max(2, Math.floor((innerWidth + CARD_GAP) / (CARD_MIN_WIDTH + CARD_GAP)));
  const cardWidth = (innerWidth - CARD_GAP * (columns - 1)) / columns;
  const rowHeight = cardWidth * 1.5 + CARD_TEXT_HEIGHT + CARD_GAP;
  const rowCount = Math.ceil(items.length / columns);
  const firstRow = Math.max(0, Math.floor(scrollTop / rowHeight) - OVERSCAN_ROWS);
  const lastRow = Math.min(rowCount, Math.ceil((scrollTop + size.height) / rowHeight) + OVERSCAN_ROWS);

  // Fetch the next page shortly before the end of the list is reached.
  useEffect(() => {
    if (rowCount > 0 && lastRow >= rowCount - 1) onNearEnd();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastRow, rowCount, loading]);

  const progress = useVodProgress();
  const visible = items.slice(firstRow * columns, lastRow * columns);

  return (
    <div ref={ref} data-nav-group onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)} className="min-h-0 flex-1 overflow-y-auto px-2 pt-2">
      {items.length === 0 ? (
        <div className="p-8 text-center text-sm text-slate-400">{loading ? 'Loading...' : empty}</div>
      ) : (
        <div className="relative" style={{ height: rowCount * rowHeight }}>
          {visible.map((item, index) => {
            const position = firstRow * columns + index;
            const row = Math.floor(position / columns);
            const column = position % columns;
            const saved = item.kind === 'movie' ? progress[progressKey(subscriptionId, 'movie', item.id)] : undefined;
            return (
              <button
                key={`${item.kind}-${item.id}`}
                type="button"
                onClick={() => onOpen(item)}
                className="absolute rounded-2xl p-0 text-left"
                style={{ top: row * rowHeight, left: column * (cardWidth + CARD_GAP), width: cardWidth }}
              >
                <Poster src={item.poster} name={item.name} className="w-full rounded-2xl" style={{ height: cardWidth * 1.5 }} />
                {item.kind === 'movie' && <span className="absolute left-1.5 bottom-12"><Watched context={{ query: item.name }} /></span>}
                {showKind && <span className="absolute left-1.5 top-1.5 rounded-full bg-black/80 px-2 py-1 text-[10px] font-bold text-white">{item.kind === 'movie' ? 'Movie' : 'Series'}</span>}
                {saved && (
                  <span className="mt-1 block h-1 overflow-hidden rounded bg-white/10">
                    <span className="block h-full bg-cyan-400" style={{ width: `${(saved.time / saved.duration) * 100}%` }} />
                  </span>
                )}
                <span className="mt-1 block truncate text-xs font-bold">{item.name}</span>
                <span className="block truncate text-[11px] text-slate-400">{[item.year, item.rating && `★ ${item.rating}`].filter(Boolean).join(' · ')}</span>
              </button>
            );
          })}
        </div>
      )}
      {loading && items.length > 0 && <div className="py-4 text-center text-xs text-slate-400">Loading more...</div>}
    </div>
  );
}

interface DetailsProps {
  list: ReturnType<typeof useWatchlist>;
  subscriptionId: number;
  item: VodItem;
  onClose: () => void;
  onPlay: (title: string, request: VodPlayRequest, context: SubtitleContext) => void;
  onDownload: (title: string, request: VodPlayRequest, context: SubtitleContext) => void;
  downloading: boolean;
}

function VodDetailsSheet({ list, subscriptionId, item, onClose, onPlay, onDownload, downloading }: DetailsProps) {
  const [details, setDetails] = useState<VodDetails | null>(null);
  const [series, setSeries] = useState<SeriesInfo | null>(null);
  const [seasonIndex, setSeasonIndex] = useState(0);
  const [failed, setFailed] = useState('');
  const playRef = useRef<HTMLButtonElement | null>(null);

  useBackHandler(true, onClose);

  useEffect(() => {
    if (item.kind === 'series') {
      api.seriesInfo(subscriptionId, item).then(setSeries).catch((err) => setFailed(`Could not load episodes: ${String(err)}`));
    } else {
      api.vodDetails(subscriptionId, item).then(setDetails).catch(() => setDetails({}));
    }
    window.setTimeout(() => playRef.current?.focus(), 50);
  }, [subscriptionId, item]);

  // Re-read resume points after the player closes.
  const progress = useVodProgress();
  const movieSaved = progress[progressKey(subscriptionId, 'movie', item.id)];
  const season = series?.seasons[seasonIndex];

  const playEpisode = (episode: SeriesEpisode, download = false) =>
    (download ? onDownload : onPlay)(`${item.name} · ${episode.title}`, {
      kind: 'episode',
      id: episode.id,
      extension: episode.extension,
      cmd: episode.cmd,
      episodeNumber: episode.cmd ? episode.number : null,
    }, { query: item.name, season: season?.number, episode: episode.number });

  return (
    <div data-nav-scope className="fixed inset-0 z-40 overflow-y-auto bg-slate-950 light:bg-slate-100" style={safePadding('1rem')}>
      <button type="button" onClick={onClose} className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-400">
        <ArrowLeft size={18} /> Back
      </button>
      <div className="flex flex-col gap-4 sm:flex-row">
        <Poster src={series?.poster || item.poster} name={item.name} className="mx-auto aspect-[2/3] w-40 shrink-0 rounded-2xl sm:mx-0 sm:w-52" />
        <div className="min-w-0 flex-1">
          <h2 className="text-2xl font-black">{item.name}</h2>
          <WatchlistButton list={list} item={item} />
          {item.kind === 'movie' && <Watched toggle context={{ query: item.name }} />}
          <div className="mt-1 flex flex-wrap gap-3 text-xs text-slate-400">
            {(details?.releaseDate || item.year) && <span>{details?.releaseDate || item.year}</span>}
            {details?.duration && <span>{details.duration}</span>}
            {(details?.rating || item.rating) && (
              <span className="flex items-center gap-1"><Star size={12} className="text-amber-300" /> {details?.rating || item.rating}</span>
            )}
            {details?.genre && <span>{details.genre}</span>}
          </div>
          {(details?.plot || series?.plot || item.plot) && <p className="mt-3 text-sm leading-relaxed text-slate-300 light:text-slate-700">{details?.plot || series?.plot || item.plot}</p>}
          {details?.director && <p className="mt-2 text-xs text-slate-500">Director: {details.director}</p>}
          {details?.cast && <p className="mt-1 line-clamp-2 text-xs text-slate-500">Cast: {details.cast}</p>}

          {item.kind === 'movie' && (
            <div><button
              ref={playRef}
              type="button"
              onClick={() => onPlay(item.name, { kind: 'movie', id: item.id, extension: item.extension, cmd: item.cmd }, { query: item.name })}
              className="btn-primary mt-4"
            >
              <Play size={18} fill="currentColor" /> {movieSaved ? `Resume from ${formatClock(movieSaved.time)}` : 'Play'}
            </button><button className="btn-secondary mt-3 ml-2" disabled={downloading} onClick={() => onDownload(item.name, { kind: 'movie', id: item.id, extension: item.extension, cmd: item.cmd }, { query: item.name })}><Download size={18} /> Download for later</button></div>
          )}
        </div>
      </div>

      {item.kind === 'series' && (
        <div className="mt-5">
          {failed && <div className="text-sm text-amber-300">{failed}</div>}
          {!series && !failed && <div className="text-sm text-slate-400">Loading episodes...</div>}
          {series && (
            <>
              <div className="mb-3 flex gap-2 overflow-x-auto pb-1">
                {series.seasons.map((s, index) => (
                  <button
                    key={s.number}
                    ref={index === 0 ? playRef : undefined}
                    type="button"
                    onClick={() => setSeasonIndex(index)}
                    className={cn('shrink-0 rounded-xl px-3 py-2 text-xs font-bold', index === seasonIndex ? 'bg-cyan-400 text-slate-950' : 'bg-white/5 light:bg-slate-200')}
                  >
                    {s.name}
                  </button>
                ))}
              </div>
              <div className="space-y-2">
                {season?.episodes.map((episode) => {
                  const saved = progress[progressKey(subscriptionId, 'episode', episode.id, episode.cmd ? episode.number : null)];
                  return (
                    <div key={episode.id} className="flex gap-2"><button
                      type="button"
                      onClick={() => playEpisode(episode)}
                      className="flex min-w-0 flex-1 items-center gap-2 rounded-2xl border border-white/10 bg-white/[0.03] p-3 text-left light:border-slate-200 light:bg-white"
                    >
                      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-cyan-400/15 text-xs font-black text-cyan-300 light:text-cyan-700">{episode.number || '•'}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-bold">{episode.title}</span>
                        <Watched context={{ query: item.name, season: season?.number, episode: episode.number }} />
                        {saved && <span className="block text-xs text-cyan-300 light:text-cyan-800">Resume from {formatClock(saved.time)}</span>}
                        {saved && (
                          <span className="mt-1 block h-1 overflow-hidden rounded bg-white/10">
                            <span className="block h-full bg-cyan-400" style={{ width: `${(saved.time / saved.duration) * 100}%` }} />
                          </span>
                        )}
                      </span>
                      {episode.duration && <span className="hidden shrink-0 text-xs text-slate-500 sm:block">{episode.duration}</span>}
                      <Play size={16} className="shrink-0 text-cyan-300" />
                    </button><Watched compact toggle context={{ query: item.name, season: season?.number, episode: episode.number }} /><button className="btn-secondary shrink-0" disabled={downloading} aria-label={`Download ${episode.title} for later`} onClick={() => playEpisode(episode, true)}><Download size={18} /></button></div>
                  );
                })}
                {season?.episodes.length === 0 && <div className="text-sm text-slate-500">No episodes in this season.</div>}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Poster({ src, name, className, style }: { src?: string | null; name: string; className?: string; style?: CSSProperties }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) {
    return (
      <span className={cn('grid place-items-center bg-white/5 p-2 text-center text-xs font-bold text-slate-400 light:bg-slate-200', className)} style={style}>
        {name}
      </span>
    );
  }
  return <img src={src} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} className={cn('bg-white/5 object-cover', className)} style={style} />;
}
