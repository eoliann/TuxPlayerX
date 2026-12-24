import { Watched } from './Watched';
import { useState } from 'react';
import { Download, Play, Trash2, X } from 'lucide-react';
import { formatBytes, type DownloadEntry } from '../downloads';

interface Props {
  entries: DownloadEntry[];
  error: string;
  busy: string;
  onPlay: (entry: DownloadEntry) => void;
  onCancel: (id: string) => void;
  onDelete: (id: string) => void;
}

export function DownloadLibrary({ entries, error, busy, onPlay, onCancel, onDelete }: Props) {
  const [confirm, setConfirm] = useState('');
  return <div className="min-h-0 flex-1 overflow-y-auto">
    <h2 className="mb-1 text-xl font-black">Downloads</h2>
    <p className="mb-4 text-xs text-slate-400">Completed videos and their saved subtitles are available without internet. Keep TuxPlayerX open while downloading. Video files use space in the application's data folder.</p>
    {error && <p role="alert" className="mb-3 text-sm text-amber-300">{error}</p>}
    {!entries.length && <div className="grid h-64 place-items-center text-center text-slate-500"><div><Download className="mx-auto mb-3" size={32} /><p>No downloads yet.</p><p className="mt-1 text-xs">Open a movie or episode and choose Download for later.</p></div></div>}
    <div className="space-y-3">
      {entries.map(entry => {
        const progress = entry.totalBytes ? Math.min(100, (entry.bytes / entry.totalBytes) * 100) : null;
        return <div key={entry.id} className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 light:border-slate-200 light:bg-slate-50">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h3 className="break-words text-sm font-bold">{entry.title}</h3>
              <Watched context={entry.context} />
              <p className="mt-1 text-xs text-slate-400">{entry.status === 'complete' ? 'Ready offline' : entry.status === 'downloading' ? (entry.totalBytes ? `Downloading ${progress!.toFixed(0)}%` : 'Connecting…') : entry.status === 'cancelling' ? 'Cancelling…' : entry.status === 'cancelled' ? 'Cancelled' : 'Download failed'} · {formatBytes(entry.bytes)}{entry.totalBytes ? ` / ${formatBytes(entry.totalBytes)}` : ''}</p>
              {entry.subtitleId && <p className="mt-1 truncate text-xs text-cyan-300" title={entry.subtitleLabel}>Saved subtitle: {entry.subtitleLabel || 'External subtitle'}</p>}
              {entry.error && <p className="mt-2 text-xs text-amber-300">{entry.error}</p>}
            </div>
            <div className="flex flex-wrap gap-2">
              {entry.status === 'complete' && <button type="button" className="btn-secondary" disabled={Boolean(busy)} onClick={() => onPlay(entry)}><Play size={14} /> Play offline</button>}
              {entry.status === 'downloading' && <button type="button" className="btn-secondary" disabled={Boolean(busy)} onClick={() => onCancel(entry.id)}><X size={14} /> Cancel download</button>}
              {!['downloading', 'cancelling'].includes(entry.status) && (confirm === entry.id ? <>
                <button type="button" className="btn-secondary text-rose-300" disabled={Boolean(busy)} onClick={() => { onDelete(entry.id); setConfirm(''); }}>Delete saved file</button>
                <button type="button" className="btn-secondary" onClick={() => setConfirm('')}>Keep</button>
              </> : <button type="button" className="btn-secondary" disabled={Boolean(busy)} onClick={() => setConfirm(entry.id)}><Trash2 size={14} /> Remove</button>)}
            </div>
          </div>
          {entry.status === 'downloading' && <progress aria-label={`Download progress for ${entry.title}`} max={100} value={progress ?? undefined} className="mt-3 h-2 w-full accent-cyan-400" />}
        </div>;
      })}
    </div>
  </div>;
}
