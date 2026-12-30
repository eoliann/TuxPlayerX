import { useCallback, useEffect, useState } from 'react';
import { FolderOpen, HardDrive, Trash2 } from 'lucide-react';
import { api } from '../api';
import { formatBytes } from '../downloads';
import type { StorageArea, StorageInfo } from '../storage';

interface Props {
  /** Desktop only: on Android the folders are private to the app and cannot be opened. */
  canOpenFolder?: boolean;
  onStatus: (status: string) => void;
}

const AREAS: { key: StorageArea; title: string; one: string; many: string; note: string; warning: string }[] = [
  {
    key: 'subtitles', title: 'Downloaded subtitles', one: 'subtitle', many: 'subtitles',
    note: 'Kept so a movie or episode reopens with its subtitle.',
    warning: 'Delete all downloaded subtitles? Movies and episodes will need their subtitle searched again. Subtitles saved with offline videos stay.',
  },
  {
    key: 'videos', title: 'Offline movies and episodes', one: 'video', many: 'videos',
    note: 'Saved with Download for later, including their subtitles.',
    warning: 'Delete all offline videos and their subtitles? Running downloads are kept.',
  },
];

/** Space used by downloads on this device, with buttons to open the folder and delete everything. */
export function StorageSettings({ canOpenFolder = false, onStatus }: Props) {
  const [info, setInfo] = useState<StorageInfo | null>(null);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState<StorageArea | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try { setInfo(await api.storageInfo()); setError(''); } catch (err) { setError(String(err)); }
  }, []);
  useEffect(() => {
    void refresh();
    // Files may have been deleted in the file manager meanwhile.
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refresh]);

  const clear = async (area: (typeof AREAS)[number]) => {
    setBusy(true);
    try {
      const { removed, kept } = await api.storageClear(area.key);
      onStatus(`${removed} ${removed === 1 ? area.one : area.many} deleted.${kept ? ` ${kept} kept because still downloading or in use.` : ''}`);
    } catch (err) {
      onStatus(String(err));
    } finally {
      setConfirm(null);
      setBusy(false);
      void refresh();
    }
  };

  return (
    <section className="space-y-3 rounded-3xl border border-white/10 p-4 light:border-slate-200" aria-label="Storage">
      <div className="flex items-center gap-2 font-black"><HardDrive size={19} className="text-cyan-400" /> Storage</div>
      {error && <p role="alert" className="text-sm text-amber-300 light:text-amber-700">{error}</p>}
      {AREAS.map((area) => {
        const usage = info?.[area.key];
        return (
          <div key={area.key} className="space-y-2 rounded-2xl border border-white/10 p-3 light:border-slate-200">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="text-sm font-bold">{area.title}</span>
              <span className="text-sm text-slate-400 light:text-slate-500">
                {usage ? `${usage.files} ${usage.files === 1 ? area.one : area.many} · ${formatBytes(usage.bytes)}` : '…'}
              </span>
            </div>
            <p className="text-xs text-slate-400 light:text-slate-500">{area.note}</p>
            {canOpenFolder && usage && <p className="break-all text-xs text-slate-500">{usage.path}</p>}
            {confirm === area.key ? (
              <>
                <p className="text-xs text-amber-300 light:text-amber-700">{area.warning}</p>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn-secondary text-rose-300 light:text-rose-700" disabled={busy} onClick={() => void clear(area)}><Trash2 size={15} /> Confirm delete</button>
                  <button type="button" className="btn-secondary" disabled={busy} onClick={() => setConfirm(null)}>Keep</button>
                </div>
              </>
            ) : (
              <div className="flex flex-wrap gap-2">
                {canOpenFolder && (
                  <button type="button" className="btn-secondary" onClick={() => api.storageOpen(area.key).catch((err) => onStatus(String(err)))}><FolderOpen size={15} /> Open folder</button>
                )}
                <button type="button" className="btn-secondary" disabled={busy || !usage?.bytes} onClick={() => setConfirm(area.key)}><Trash2 size={15} /> Delete all</button>
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
