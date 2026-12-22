import { useEffect, useState } from 'react';
import { ExternalLink, Link2, RefreshCw, ShieldCheck, Unlink } from 'lucide-react';
import { api } from '../api';
import type { RemoteStatus } from '../remote';

export function RemoteDeviceSettings({ onDataChanged, onStatus }: { onDataChanged?: () => void; onStatus: (message: string) => void }) {
  const [status, setStatus] = useState<RemoteStatus | null>(null);
  const [url, setUrl] = useState('https://tpx.adymedia.ro');
  const [name, setName] = useState('My TuxPlayerX');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    let active = true; let pending = false;
    const poll = async () => {
      if (pending) return; pending = true;
      try { const data = await api.remoteStatus(); if (active) { setStatus(data); setClock(Date.now()); setError(''); } }
      catch (error) { if (active) setError(String(error)); }
      finally { pending = false; }
    };
    void poll(); const timer = window.setInterval(poll, 4000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);
  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await action(); } catch (error) { setError(String(error)); } finally { setBusy(false); }
  };
  const field = 'w-full rounded-xl border border-white/15 bg-slate-900 px-3 py-2 text-sm text-white light:border-slate-300 light:bg-white light:text-slate-950';
  const expired = status?.expiresAt != null && status.expiresAt * 1000 <= clock;
  return <section className="space-y-3 rounded-3xl border border-white/10 p-4 light:border-slate-200" aria-label="Device Portal">
    <div className="flex items-center gap-2 font-black"><ShieldCheck size={19} className="text-cyan-400" /> Device Portal</div>
    <p className="text-xs text-slate-400">Send M3U playlists or portal + MAC subscriptions to this device from your web account. Watchlists and viewing progress sync automatically across devices receiving the same saved line from this account. Local subscriptions stay on this device.</p>
    {(error || status?.error) && <p role="alert" className="break-words text-sm text-amber-300">{error || status?.error}</p>}
    {!status?.deviceId ? <form className="space-y-3" onSubmit={event => { event.preventDefault(); void run(async () => { const data = await api.remotePairStart(url, name); setStatus(data); }); }}>
      <label className="block text-xs">Portal address<input type="url" required value={url} onChange={event => setUrl(event.target.value)} className={`${field} mt-1`} /></label>
      <label className="block text-xs">Device name<input required maxLength={128} value={name} onChange={event => setName(event.target.value)} className={`${field} mt-1`} placeholder="Living room TV" /></label>
      <button className="btn-secondary" disabled={busy || !status}><Link2 size={16} /> Generate pairing code</button>
    </form> : <>
      <p className="break-words text-sm font-bold">{status.deviceName}</p>
      {status.paired ? <><p className="text-sm text-emerald-400">Paired with {status.owner || 'your account'}</p><p className="break-all text-xs text-slate-500">Device ID: {status.deviceId}</p><p className="text-xs text-slate-400">{status.lastSync ? `Last sync: ${new Date(status.lastSync * 1000).toLocaleString()}` : 'Waiting for first sync.'}</p></> : <div className="rounded-2xl bg-cyan-400/10 p-4"><p className="text-xs text-slate-400">In the portal choose Associate device and enter:</p><p className="my-2 text-center font-mono text-3xl font-black tracking-widest text-cyan-300">{status.pairCode?.replace(/^(.{4})(.{4})$/, '$1-$2')}</p><p className="text-xs text-slate-400">{expired ? 'Code expired. Disconnect and generate a new code.' : 'The code expires after 10 minutes. Keep TuxPlayerX open.'}</p><p className="mt-2 break-all text-xs text-cyan-300">{status.portalUrl}</p></div>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => void run(async () => { await api.openUrl(status.portalUrl); })}><ExternalLink size={15} /> Open portal</button>
        <button type="button" className="btn-secondary" disabled={busy || expired} onClick={() => void run(async () => { const count = await api.remoteSync(); setStatus(await api.remoteStatus()); if (count) onDataChanged?.(); onStatus(count ? `${count} subscription change(s) applied.` : 'Device Portal sync complete.'); })}><RefreshCw size={15} /> Sync now</button>
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => setConfirm(true)}><Unlink size={15} /> Disconnect</button>
      </div>
      {confirm && <div className="space-y-2 rounded-xl border border-white/10 p-3"><p className="text-xs text-slate-400">Stop receiving configurations from this portal? Watchlist and viewing progress sync will stop. Saved subscriptions, watchlists and downloads remain on this device.</p><div className="flex flex-wrap gap-2"><button className="btn-secondary text-rose-300" disabled={busy} onClick={() => void run(async () => { await api.remoteDisconnect(); setStatus(await api.remoteStatus()); setConfirm(false); })}>Confirm disconnect</button><button className="btn-secondary" onClick={() => setConfirm(false)}>Keep association</button></div></div>}
    </>}
  </section>;
}
