import { useEffect, useRef, useState } from 'react';
import { api } from '../../core/api';
import { decodeSrt, MAX_SUBTITLE_BYTES, parseSrt, type SubtitleContext, type SubtitleFile, type SubtitleResult, type SubtitleStatus } from '../../core/subtitles';

interface Props {
  context: SubtitleContext;
  selected: SubtitleFile | null;
  onSelect: (file: SubtitleFile | null, label: string) => void;
  onClose: () => void;
}

export function VodSubtitles({ context, selected, onSelect, onClose }: Props) {
  const [status, setStatus] = useState<SubtitleStatus>({ configured: false, loggedIn: false });
  const [key, setKey] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [query, setQuery] = useState(context.query);
  const [season, setSeason] = useState(context.season?.toString() ?? '');
  const [episode, setEpisode] = useState(context.episode?.toString() ?? '');
  const [language, setLanguage] = useState('ro');
  const [results, setResults] = useState<SubtitleResult[]>([]);
  const [searched, setSearched] = useState(false);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState('');
  const [showConfig, setShowConfig] = useState(false);
  const alive = useRef(true);
  const dialog = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    alive.current = true;
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    api.subtitleStatus().then(value => {
      if (!alive.current) return;
      setStatus(value);
      setShowConfig(!value.configured);
    }).catch(error => alive.current && setMessage(String(error)))
      .finally(() => alive.current && setBusy(false));
    return () => { alive.current = false; previous?.focus(); };
  }, []);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setMessage('');
    try { await action(); }
    catch (error) { if (alive.current) setMessage(String(error)); }
    finally { if (alive.current) setBusy(false); }
  };

  const search = () => run(async () => {
    const number = (value: string) => {
      if (!value.trim()) return undefined;
      if (!/^\d+$/.test(value) || Number(value) > 9999) throw new Error('Season and episode must be whole numbers from 0 to 9999.');
      return Number(value);
    };
    setResults([]);
    setSearched(false);
    const result = await api.subtitleSearch({ query, season: number(season), episode: number(episode) }, language);
    if (!alive.current) return;
    setResults(result.items);
    setMore(result.totalPages > 1);
    setSearched(true);
  });

  const importFile = (file: File) => run(async () => {
    if (!/\.srt$/i.test(file.name) || file.size > MAX_SUBTITLE_BYTES) throw new Error('Choose an .srt file under 4 MB.');
    const content = decodeSrt(await file.arrayBuffer());
    parseSrt(content);
    const saved = await api.subtitleImport(content);
    if (alive.current) { onSelect(saved, file.name); onClose(); }
  });

  const inputClass = 'w-full rounded-xl border border-white/15 bg-slate-900 px-3 py-2 text-sm text-white light:border-slate-300 light:bg-white light:text-slate-950';
  return (
    <div ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Subtitles" onKeyDown={event => {
      if (event.key === 'Escape' && !busy) { event.stopPropagation(); onClose(); }
      if (event.key === 'Tab') {
        const elements = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled):not([type="file"]), select:not(:disabled)') || []);
        const first = elements[0]; const last = elements[elements.length - 1];
        if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialog.current)) { event.preventDefault(); first?.focus(); }
      }
    }} className="absolute inset-0 z-30 flex flex-col rounded-[2rem] bg-slate-950 p-5 text-white outline-none light:bg-white light:text-slate-950">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-lg font-black">Subtitles · OpenSubtitles</h3>
        <div className="flex gap-2">
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => fileInput.current?.click()}>Load .srt</button>
          {selected && <button type="button" className="btn-secondary" disabled={busy} onClick={() => { onSelect(null, ''); onClose(); }}>Turn off external subtitle</button>}
          <button type="button" className="btn-secondary" disabled={busy} onClick={onClose}>Close</button>
        </div>
      </div>
      <input ref={fileInput} type="file" accept=".srt" className="hidden" onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file) void importFile(file);
      }} />
      <div className="min-h-0 flex-1 overflow-y-auto space-y-4">
        <p className="text-xs text-slate-400">Romanian is selected by default. Choose a release matching your video; title matches may need synchronization.</p>
        <button type="button" className="text-sm text-cyan-400" onClick={() => setShowConfig(!showConfig)} aria-expanded={showConfig}>
          {showConfig ? 'Hide' : 'Show'} API key &amp; optional account · {status.loggedIn ? 'Signed in (this session)' : 'Anonymous'}
        </button>
        {showConfig && (
          <div className="space-y-3 rounded-xl border border-white/15 p-3 light:border-slate-200">
            <p className="text-xs text-slate-400">An application API key is required for online search. Your key is saved locally. Account login is optional; the password is not saved.</p>
            <button type="button" className="text-sm text-cyan-400" onClick={() => api.openUrl('https://www.opensubtitles.com/en/consumers').catch(error => setMessage(String(error)))}>Create an OpenSubtitles API key ↗</button>
            <form className="flex gap-2" onSubmit={event => { event.preventDefault(); void run(async () => {
              await api.subtitleSaveKey(key);
              const next = await api.subtitleStatus();
              if (alive.current) { setStatus(next); setKey(''); setMessage(next.configured ? 'API key saved. You can search without signing in.' : 'API key removed.'); }
            }); }}>
              <label className="flex-1 text-xs">{status.configured ? 'Replace API key' : 'API key'}
                <input type="password" autoComplete="off" value={key} onChange={e => setKey(e.target.value)} className={inputClass} placeholder={status.configured ? 'A key is already configured' : 'Paste your API key'} required maxLength={512} />
              </label>
              <button type="submit" disabled={busy} className="btn-secondary self-end">Save key</button>
              {status.configured && <button type="button" disabled={busy} className="btn-secondary self-end" onClick={() => void run(async () => {
                await api.subtitleSaveKey('');
                if (alive.current) { setStatus({ configured: false, loggedIn: false }); setKey(''); setResults([]); setSearched(false); }
              })}>Remove key</button>}
            </form>
            {!status.loggedIn ? (
              <form className="flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); void run(async () => {
                try { await api.subtitleLogin(username, password); }
                finally { if (alive.current) setPassword(''); }
                const next = await api.subtitleStatus();
                if (alive.current) { setStatus(next); setMessage('Signed in for this application session.'); }
              }); }}>
                <label className="min-w-40 flex-1 text-xs">Username<input value={username} onChange={e => setUsername(e.target.value)} className={inputClass} autoComplete="username" required /></label>
                <label className="min-w-40 flex-1 text-xs">Password<input type="password" value={password} onChange={e => setPassword(e.target.value)} className={inputClass} autoComplete="off" required /></label>
                <button type="submit" className="btn-secondary self-end" disabled={busy || !status.configured}>Sign in (optional)</button>
              </form>
            ) : <button type="button" className="btn-secondary" disabled={busy} onClick={() => void run(async () => {
              await api.subtitleLogout();
              if (alive.current) setStatus(s => ({ ...s, loggedIn: false }));
            })}>Sign out</button>}
          </div>
        )}
        <form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); void search(); }}>
          <label className="min-w-48 flex-1 text-xs">Movie / series title<input className={inputClass} value={query} onChange={e => setQuery(e.target.value)} required maxLength={256} /></label>
          <label className="w-24 text-xs">Season<input className={inputClass} type="number" min="0" max="9999" value={season} onChange={e => setSeason(e.target.value)} placeholder="Any" /></label>
          <label className="w-24 text-xs">Episode<input className={inputClass} type="number" min="0" max="9999" value={episode} onChange={e => setEpisode(e.target.value)} placeholder="Any" /></label>
          <label className="w-36 text-xs">Language<select className={inputClass} value={language} onChange={e => setLanguage(e.target.value)}>
            <option value="ro">Română</option><option value="en">English</option><option value="fr">Français</option><option value="de">Deutsch</option><option value="it">Italiano</option><option value="es">Español</option>
          </select></label>
          <button type="submit" className="btn-secondary" disabled={busy || !status.configured}>Search</button>
        </form>
        <div role="status" aria-live="polite" className="text-sm text-cyan-300 light:text-cyan-700">{busy ? 'Working…' : message}</div>
        {searched && !results.length && <p className="text-sm text-slate-400">No subtitles found. Try the original title, adjust season/episode, or load an .srt file.</p>}
        {more && <p className="text-xs text-slate-400">Showing the first page. Refine the title or episode to narrow the results.</p>}
        <div className="space-y-2">
          {results.map(item => <button key={item.fileId} type="button" disabled={busy} className="block w-full rounded-xl border border-white/10 p-3 text-left hover:bg-white/5 disabled:opacity-50 light:border-slate-200 light:hover:bg-slate-100" onClick={() => void run(async () => {
            const file = await api.subtitleDownload(item.fileId);
            parseSrt(file.content);
            if (alive.current) { onSelect(file, item.release || item.name); onClose(); }
          })}>
            <span className="block break-all text-sm font-bold">{item.release || item.name}</span>
            <span className="block break-all text-xs text-slate-400">{item.name} · {item.language.toUpperCase()} · {item.downloads} downloads{item.hearingImpaired ? ' · Hearing impaired' : ''}</span>
          </button>)}
        </div>
      </div>
    </div>
  );
}
