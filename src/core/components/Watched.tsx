import { useSyncExternalStore } from 'react';
import { CheckCircle2, Circle } from 'lucide-react';
import type { SubtitleContext } from '../subtitles';
import { isWatched, markWatched, subscribeWatched, watchedKey } from '../watched';

export function Watched({ context, toggle = false, compact = false }: {
  context: SubtitleContext; toggle?: boolean; compact?: boolean;
}) {
  const key = watchedKey(context);
  const seen = useSyncExternalStore(subscribeWatched, () => isWatched(key));
  if (!key) return null;
  if (!toggle) return seen ? (
    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-800 px-2 py-1 text-[10px] font-bold text-white">
      <CheckCircle2 size={12} /> Watched
    </span>
  ) : null;
  const label = seen ? 'Mark as unwatched' : 'Mark as watched';
  const Icon = seen ? CheckCircle2 : Circle;
  return <button type="button" aria-pressed={seen} aria-label={label} title={label}
    className={'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl text-xs font-bold ' +
      (compact ? 'min-h-11 w-10 ' : 'my-1 self-start px-3 py-2 ') +
      (seen ? 'bg-emerald-800 text-white' : 'bg-slate-500/15 text-slate-400 light:text-slate-700')}
    onClick={() => markWatched(key, !seen)}>
    <Icon size={17} />{!compact && (seen ? 'Watched' : label)}
  </button>;
}
