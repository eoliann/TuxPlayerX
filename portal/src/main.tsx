import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CheckCircle2, ChevronDown, CircleHelp, Laptop, LogOut, MonitorPlay, Plus, RefreshCw, ShieldCheck, Smartphone, Tv, X } from 'lucide-react';
import './portal.css';

type Device = { id: string; name: string; platform: string; lastSeen: number; protocol?: number };
type Command = { id: string; name: string; kind: string; status: string; createdAt: number; healthStatus?: string | null; healthCheckedAt?: number | null; healthExpiresAt?: string | null; healthChannelCount?: number | null };
type Session = { user: { username: string } | null; csrf: string };
let csrf = '';
async function request<T>(route: string, body?: unknown, deviceId?: string): Promise<T> {
  const url = new URL('api.php', window.location.href); url.searchParams.set('route', route);
  if (deviceId) url.searchParams.set('deviceId', deviceId);
  const response = await fetch(url, { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json', 'X-Portal-CSRF': csrf }, body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json().catch(() => { throw new Error('Portalul nu este instalat sau serviciul PHP nu răspunde.'); });
  if (!response.ok) {
    if (response.status === 401 && route !== 'login') window.dispatchEvent(new Event('portal-session-expired'));
    throw new Error(result.error || 'Cererea nu a reușit.');
  }
  return result;
}
const empty = { name: '', type: 'm3u', url: '', portalUrl: '', macAddress: '', isDefault: false };
const states: Record<string, string> = { pending: 'Așteaptă dispozitivul', applied: 'Adăugat în aplicație', failed: 'Respins de dispozitiv', cancelled: 'Anulat', expired: 'Expirat', delete_pending: 'Ștergere în așteptare', delete_failed: 'Ștergere nereușită', deleted: 'Șters de pe dispozitiv' };
const healthLabels: Record<string, string> = { pending: 'Verificare în așteptare', functional: 'Funcțională', unavailable: 'Indisponibilă la verificare', expired: 'Abonament expirat', unknown: 'Rezultat neconcludent', missing: 'Lipsește din aplicație' };
const Icon = ({ platform }: { platform: string }) => platform === 'android' ? <Tv size={22} /> : <Laptop size={22} />;

export function Portal() {
  const [session, setSession] = useState<Session | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [devices, setDevices] = useState<Device[]>([]);
  const [selected, setSelected] = useState('');
  const [commands, setCommands] = useState<Command[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [code, setCode] = useState('');
  const [pairing, setPairing] = useState(false);
  const [draft, setDraft] = useState(empty);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [changePassword, setChangePassword] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [confirmForget, setConfirmForget] = useState<string | null>(null);
  const [healthFilter, setHealthFilter] = useState('all');
  const active = devices.find(item => item.id === selected);
  const visibleCommands = commands.filter(item => healthFilter === 'all' || (!['deleted','delete_pending'].includes(item.status) && (healthFilter === 'functional' ? item.healthStatus === 'functional' : healthFilter === 'unavailable' ? ['unavailable','expired','missing'].includes(item.healthStatus ?? '') : !item.healthStatus || ['pending','unknown'].includes(item.healthStatus))));
  const setAuth = (value: Session) => { csrf = value.csrf; setSession(value); };
  const refresh = async () => {
    const list = await request<{ devices: Device[] }>('devices');
    setDevices(list.devices);
    setSelected(old => list.devices.some(item => item.id === old) ? old : list.devices[0]?.id ?? '');
  };
  useEffect(() => {
    let active = true;
    request<Session>('session').then(value => { if (active) setAuth(value); }).catch(error => active && setError(String(error.message))).finally(() => active && setInitializing(false));
    return () => { active = false; };
  }, []);
  useEffect(() => {
    let active = true;
    const expired = () => {
      setSession(null); csrf = ''; setDevices([]); setCommands([]); setSelected(''); setPairing(false); setChangePassword(false);
      void request<Session>('session').then(value => { if (active) setAuth(value); }).catch(() => undefined);
    };
    window.addEventListener('portal-session-expired', expired);
    return () => { active = false; window.removeEventListener('portal-session-expired', expired); };
  }, []);
  useEffect(() => {
    if (!session?.user) return;
    let alive = true; let pending = false;
    const poll = async () => { if (pending) return; pending = true; try {
      const list = await request<{ devices: Device[] }>('devices');
      if (alive) { setDevices(list.devices); setSelected(old => list.devices.some(item => item.id === old) ? old : list.devices[0]?.id ?? ''); }
    } catch (error) { if (alive) setError((error as Error).message); } finally { pending = false; } };
    void poll(); const timer = window.setInterval(poll, 15000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [session?.user?.username]);
  useEffect(() => {
    setCommands([]); setConfirmRevoke(false); setConfirmDelete(null); setConfirmForget(null); setDraft(empty); setHealthFilter('all');
    if (!selected || !session?.user) return;
    let alive = true; let pending = false;
    const poll = async () => { if (pending) return; pending = true; try {
      const data = await request<{ commands: Command[] }>('commands', undefined, selected);
      if (alive) setCommands(data.commands);
    } catch (error) { if (alive) setError((error as Error).message); } finally { pending = false; } };
    void poll(); const timer = window.setInterval(poll, 5000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [selected, session?.user?.username]);
  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError(''); setNotice('');
    try { await action(); } catch (error) { setError((error as Error).message); } finally { setBusy(false); }
  };
  const checkLines = (id?: string) => run(async () => {
    const result = await request<{ queued: number }>(id ? 'check-subscription' : 'check-all', { deviceId: selected, id });
    setCommands((await request<{ commands: Command[] }>('commands', undefined, selected)).commands);
    setNotice(result.queued ? 'Verificare solicitată. Dispozitivul va raporta rezultatul când este conectat.' : 'Verificările sunt deja în așteptare.');
  });
  const alerts = <>{error && <div className="alert error" role="alert">{error}</div>}{notice && <div className="alert success" role="status"><CheckCircle2 size={18} />{notice}</div>}</>;
  return <div className="shell"><header className="topbar"><a className="brand" href="./"><span className="brand-icon"><MonitorPlay size={25} /></span><span>TuxPlayerX<small>Device Portal</small></span></a>{session?.user && <div className="account"><span>{session.user.username}</span><button className="quiet" disabled={busy} onClick={() => setChangePassword(!changePassword)}>Parolă</button><button className="quiet" disabled={busy} onClick={() => void run(async () => { await request('logout', {}); const fresh = await request<Session>('session'); setAuth(fresh); setDevices([]); setCommands([]); setSelected(''); })}><LogOut size={17} /> Ieșire</button></div>}</header>
    {initializing ? <main className="login"><p>Se conectează la portal…</p></main> : !session?.user ? <main className="login"><div className="eyebrow">CONFIGURARE DE ORIUNDE</div><h1>Listele tale.<br /><span>Pe ecranul dorit.</span></h1><p className="intro">Conectează-te pentru a adăuga abonamente pe dispozitivele tale Windows, Linux și Android.</p><form className="panel login-form" onSubmit={event => { event.preventDefault(); void run(async () => { try { const value = await request<Session>('login', { username, password }); setAuth(value); } finally { setPassword(''); } }); }}><h2>Autentificare</h2>{alerts}<label>Nume de utilizator<input autoComplete="username" value={username} required maxLength={64} onChange={event => setUsername(event.target.value)} /></label><label>Parolă<input type="password" autoComplete="current-password" value={password} required onChange={event => setPassword(event.target.value)} /></label><button className="primary" disabled={busy || !session}>{busy ? 'Se verifică…' : 'Intră în cont'}</button></form></main> : <main>
      <div className="page-heading"><div><div className="eyebrow">CONTUL TĂU · DISPOZITIVELE TALE</div><h1>Pregătit pentru vizionare.</h1><p className="intro">Alege dispozitivul și trimite-i un abonament. Aplicația îl preia când este deschisă.</p></div><button className="primary" onClick={() => setPairing(!pairing)}><Plus size={18} /> Asociază dispozitiv</button></div>
      {alerts}
      {changePassword && <form className="panel inline-form" onSubmit={event => { event.preventDefault(); void run(async () => { try { const value = await request<{ csrf: string }>('password', { current: currentPassword, next: newPassword }); csrf = value.csrf; setChangePassword(false); setNotice('Parolă actualizată. Celelalte sesiuni au fost deconectate.'); } finally { setCurrentPassword(''); setNewPassword(''); } }); }}><h2>Schimbă parola</h2><label>Parola actuală<input type="password" autoComplete="current-password" required value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} /></label><label>Parola nouă (minimum 12 caractere)<input type="password" autoComplete="new-password" required minLength={12} maxLength={72} value={newPassword} onChange={event => setNewPassword(event.target.value)} /></label><button className="primary" disabled={busy}>Salvează parola</button><button type="button" className="quiet" onClick={() => { setChangePassword(false); setCurrentPassword(''); setNewPassword(''); }}>Închide</button></form>}
      {pairing && <form className="panel pair-form" onSubmit={event => { event.preventDefault(); void run(async () => { await request('pair', { code }); setCode(''); setPairing(false); await refresh(); setNotice('Dispozitiv asociat. Poți trimite primul abonament.'); }); }}><div><h2>Asociază un dispozitiv</h2><p className="muted">În TuxPlayerX deschide Settings → Device Portal și generează codul de asociere.</p></div><label>Codul afișat în aplicație<input className="pair-code" value={code} autoComplete="off" required maxLength={16} placeholder="ABCD-2345" onChange={event => setCode(event.target.value.toUpperCase())} /></label><button className="primary" disabled={busy}>Asociază</button><button type="button" className="icon-button" aria-label="Închide asocierea" onClick={() => setPairing(false)}><X size={20} /></button></form>}
      <div className="workspace"><aside><div className="section-label"><h2>Dispozitive</h2><span>{devices.length}</span></div>{devices.length ? <div className="device-list">{devices.map(device => <button key={device.id} className={`device ${device.id === selected ? 'selected' : ''}`} onClick={() => setSelected(device.id)}><span className="device-icon"><Icon platform={device.platform} /></span><span><strong>{device.name}</strong><small>{device.platform === 'android' ? 'Android / Android TV' : device.platform === 'linux' ? 'Linux' : 'Windows'}</small><small>{Date.now() / 1000 - device.lastSeen < 90 ? 'Conectat recent' : `Ultima conectare: ${new Date(device.lastSeen * 1000).toLocaleString('ro-RO')}`}</small></span></button>)}</div> : <div className="empty"><Smartphone size={30} /><h3>Primul tău dispozitiv</h3><p>Generează codul din aplicație, apoi apasă Asociază dispozitiv.</p></div>}<div className="help"><ShieldCheck size={19} /><p>Doar dispozitivele asociate contului tău pot primi configurații de aici.</p></div></aside>
      <section className="device-content">{active ? <><div className="device-heading"><div><div className="eyebrow">DISPOZITIV SELECTAT</div><h2>{active.name}</h2><p className="muted">ID: <code>{active.id}</code></p></div><button className="quiet" disabled={busy} onClick={() => void run(refresh)} aria-label="Actualizează dispozitivele"><RefreshCw size={18} /></button></div>
        <form className="panel subscription-form" onSubmit={event => { event.preventDefault(); void run(async () => { await request('queue', { deviceId: selected, subscription: draft }); setDraft(empty); const data = await request<{ commands: Command[] }>('commands', undefined, selected); setCommands(data.commands); setNotice('Abonament trimis. Va fi adăugat când dispozitivul se conectează.'); }); }}><h2>Adaugă un abonament</h2><div className="type-tabs">{[['m3u', 'Listă M3U'], ['mac', 'Portal + MAC']].map(([value, label]) => <button type="button" key={value} className={draft.type === value ? 'active' : ''} onClick={() => setDraft(old => ({ ...old, type: value }))}>{label}</button>)}</div><label>Nume abonament<input required maxLength={128} placeholder="De exemplu: TV acasă" value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>{draft.type === 'm3u' ? <label>Adresa listei M3U<input type="url" required maxLength={8192} placeholder="https://furnizor.example/get.php?username=…&password=…" value={draft.url} onChange={event => setDraft({ ...draft, url: event.target.value })} /><small>Copiază adresa listei din mesajul Telegram, inclusiv parametrii de autentificare.</small></label> : <><label>Adresa portalului<input type="url" required maxLength={8192} placeholder="https://furnizor.example/c/" value={draft.portalUrl} onChange={event => setDraft({ ...draft, portalUrl: event.target.value })} /></label><label>MAC-ul abonamentului IPTV<input required maxLength={17} pattern="([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}" placeholder="00:1A:79:12:34:56" value={draft.macAddress} onChange={event => setDraft({ ...draft, macAddress: event.target.value.toUpperCase() })} /><small>MAC-ul autorizat de furnizor, care poate fi diferit de adresa de rețea a dispozitivului.</small></label></>}<label className="check"><input type="checkbox" checked={draft.isDefault} onChange={event => setDraft({ ...draft, isDefault: event.target.checked })} /> Setează ca abonament implicit</label><button className="primary" disabled={busy}>Trimite către {active.name}</button></form>
        <section className="panel history"><h2>Verificare linii</h2><p className="muted">Abonamente trimise către {active.name}. Funcțională înseamnă că lista sau portalul răspunde și oferă canale; verificarea nu garantează funcționarea fiecărui flux video. Aplicația trebuie să fie deschisă.</p><div className="check-toolbar"><button className="quiet" disabled={busy || !commands.some(item => !['deleted','delete_pending'].includes(item.status))} onClick={() => void checkLines()}>Verifică toate liniile</button><label>Filtrează<select aria-label="Filtrează linii" value={healthFilter} onChange={event => setHealthFilter(event.target.value)}><option value="all">Toate liniile</option><option value="functional">Funcționale</option><option value="unavailable">Indisponibile / expirate</option><option value="unchecked">Neverificate / neconcludente</option></select></label></div>{visibleCommands.length ? visibleCommands.map(item => <article key={item.id}><div><strong>{item.name}</strong><small>{item.kind === 'mac' ? 'Portal + MAC' : 'M3U'} · {new Date(item.createdAt * 1000).toLocaleString('ro-RO')}</small></div><span className={`status ${item.status}`}>{states[item.status] ?? item.status}</span>
          {!['deleted','delete_pending'].includes(item.status) && <><div className="health-result"><span className={`status health-${item.healthStatus ?? 'unknown'}`}>{item.healthStatus ? healthLabels[item.healthStatus] ?? 'Neverificată' : 'Neverificată'}</span>{item.healthCheckedAt && <small>Ultima verificare: {new Date(item.healthCheckedAt * 1000).toLocaleString('ro-RO')}{item.healthExpiresAt ? ` · Expiră: ${item.healthExpiresAt}` : ''}{item.healthChannelCount != null ? ` · Canale: ${item.healthChannelCount}` : ''}</small>}</div><button className="quiet" disabled={busy || item.healthStatus === 'pending'} onClick={() => void checkLines(item.id)}>Verifică linia</button></>}
          {((item.status === 'delete_pending') || item.healthStatus === 'pending') && (active.protocol ?? 1) < 2 && <small>Verificarea și ștergerea necesită Windows/Linux 2.2.1 sau Android 1.3.1.</small>}{item.status === 'pending' && <button className="quiet" disabled={busy} onClick={() => void run(async () => { await request('cancel', { deviceId: selected, id: item.id }); setCommands(old => old.map(row => row.id === item.id ? { ...row, status: 'cancelled' } : row)); })}>Anulează</button>}
          {!['deleted', 'delete_pending'].includes(item.status) && <button className="quiet" disabled={busy} onClick={() => setConfirmDelete(item.id)}>Șterge abonamentul</button>}
          
          {item.status === 'deleted' && <button className="quiet" disabled={busy} onClick={() => setConfirmForget(item.id)}>Elimină din istoric</button>}
          {confirmDelete === item.id && <div className="delete-confirm" role="group" aria-label="Confirmare ștergere abonament"><p>Ștergi abonamentul „{item.name}” de pe {active.name}? Vor fi eliminate abonamentul și canalele sale din aplicație. Videoclipurile descărcate rămân salvate. Dispozitivul trebuie să se conecteze pentru a confirma ștergerea.</p><button className="danger" disabled={busy} onClick={() => void run(async () => { await request('delete-subscription', { deviceId: selected, id: item.id }); setCommands(old => old.map(row => row.id === item.id ? { ...row, status: 'delete_pending' } : row)); setConfirmDelete(null); setHealthFilter('all'); setNotice('Ștergere solicitată. Se așteaptă confirmarea dispozitivului.'); })}>Confirmă ștergerea</button><button className="quiet" onClick={() => setConfirmDelete(null)}>Păstrează abonamentul</button></div>}
          {confirmForget === item.id && <div className="delete-confirm" role="group" aria-label="Confirmare eliminare istoric"><p>Elimini din istoric înregistrarea abonamentului deja șters?</p><button className="danger" disabled={busy} onClick={() => void run(async () => { await request('forget', { deviceId: selected, id: item.id }); setCommands(old => old.filter(row => row.id !== item.id)); setConfirmForget(null); })}>Confirmă eliminarea din istoric</button><button className="quiet" onClick={() => setConfirmForget(null)}>Păstrează istoricul</button></div>}</article>) : <p className="muted">{commands.length ? 'Nicio linie nu corespunde filtrului ales.' : 'Niciun abonament trimis către acest dispozitiv.'}</p>}<p className="muted">Listele deja existente în aplicație sunt păstrate. După confirmarea primirii, portalul elimină datele de acces ale abonamentului din coada de livrare.</p></section>
        <div className="revoke">{confirmRevoke ? <><p>Dispozitivul nu va mai primi configurații. Abonamentele deja salvate în aplicație vor rămâne disponibile.</p><button className="danger" disabled={busy} onClick={() => void run(async () => { await request('revoke', { deviceId: selected }); await refresh(); setConfirmRevoke(false); setNotice('Asocierea a fost revocată.'); })}>Confirmă revocarea</button><button className="quiet" onClick={() => setConfirmRevoke(false)}>Păstrează</button></> : <button className="quiet" onClick={() => setConfirmRevoke(true)}>Revocă asocierea acestui dispozitiv</button>}</div>
      </> : <div className="empty content-empty"><MonitorPlay size={44} /><h2>Un singur portal.<br />Toate ecranele tale.</h2><p>Asociază primul dispozitiv pentru a adăuga liste M3U și portaluri IPTV de pe telefon sau calculator.</p><button className="primary" onClick={() => setPairing(true)}><Plus size={18} /> Asociază dispozitiv</button></div>}</section></div>
      <footer><CircleHelp size={17} /><span>Dispozitivul trebuie să aibă TuxPlayerX deschis și conexiune la internet pentru a primi abonamente.</span></footer>
    </main>}</div>;
}

createRoot(document.getElementById('root')!).render(<React.StrictMode><Portal /></React.StrictMode>);
