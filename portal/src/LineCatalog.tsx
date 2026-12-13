import React, { useEffect, useRef, useState } from 'react';
type Api = <T>(route: string, body?: unknown, deviceId?: string, signal?: AbortSignal) => Promise<T>;
type Line = { id: string; name: string; kind: string; healthStatus?: string; healthCheckedAt?: number; healthExpiresAt?: string; healthChannelCount?: number };
const labels: Record<string,string> = { checking: 'Se verifică…', functional: 'Funcțională', unavailable: 'Indisponibilă la verificare', expired: 'Abonament expirat', unknown: 'Rezultat neconcludent' };
const empty = { name:'',type:'m3u',url:'',portalUrl:'',macAddress:'',isDefault:false };
export function LineCatalog({ api }: { api: Api }) {
  const [lines,setLines]=useState<Line[]>([]),[legacy,setLegacy]=useState(0),[filter,setFilter]=useState('all');
  const [draft,setDraft]=useState(empty),[adding,setAdding]=useState(false),[saving,setSaving]=useState(false),[error,setError]=useState('');
  const [checking,setChecking]=useState<string[]>([]),[removing,setRemoving]=useState<string|null>(null);
  const alive=useRef(true), fetching=useRef(false), inFlight=useRef(new Set<string>());
  const load=async()=>{if(fetching.current)return;fetching.current=true;try{const data=await api<{lines:Line[];legacyCount:number}>('lines');if(alive.current){setLines(data.lines);setLegacy(data.legacyCount);}}catch(e){if(alive.current)setError((e as Error).message);}finally{fetching.current=false;}};
  useEffect(()=>{alive.current=true;void load();const refresh=()=>{void load();};window.addEventListener('portal-lines-updated',refresh);return()=>{alive.current=false;window.removeEventListener('portal-lines-updated',refresh);};},[]);
  const check=async(id:string)=>{
    if(inFlight.current.has(id)||!alive.current)return;
    inFlight.current.add(id);setChecking([...inFlight.current]);setError('');
    const controller=new AbortController();const timer=window.setTimeout(()=>controller.abort(),25000);
    try{
      const response=await api<{health:{status:string;expiresAt?:string;channelCount?:number}}>('line/check',{id},undefined,controller.signal);
      if(alive.current)setLines(old=>old.map(line=>line.id===id?{...line,healthStatus:response.health.status,healthCheckedAt:Date.now()/1000,healthExpiresAt:response.health.expiresAt,healthChannelCount:response.health.channelCount}:line));
    }catch(e){if(alive.current){setError(controller.signal.aborted?'Verificarea a depășit 25 de secunde. Reîncearcă manual mai târziu.':(e as Error).message);setLines(old=>old.map(line=>line.id===id?{...line,healthStatus:'unknown'}:line));}}
    finally{window.clearTimeout(timer);inFlight.current.delete(id);if(alive.current)setChecking([...inFlight.current]);}
  };
  const visible=lines.filter(line=>filter==='all'||(filter==='functional'?line.healthStatus==='functional':filter==='unavailable'?['unavailable','expired'].includes(line.healthStatus??''):!line.healthStatus||['unknown','checking'].includes(line.healthStatus)));
  return <section className="panel history line-catalog" aria-label="Verificare independentă a liniilor"><div className="catalog-heading"><div><h2>Verificare linii</h2><p className="muted">Verificare direct din platformă. Dispozitivele pot fi închise sau neasociate. Se verifică accesul la listă și catalogul de canale, fără pornirea fluxurilor video.</p></div><button className="quiet" onClick={()=>setAdding(!adding)}>Adaugă o linie pentru verificare</button></div>
    <p className="live-checks" role="status">Verificarea pornește numai când apeși „Verifică acum” la linia dorită. Rezultatul apare fără reîncărcarea paginii.{checking.length>0&&' Verificare în curs…'}</p>
    {error&&<p className="alert error" role="alert">{error}</p>}
    {legacy>0&&<p className="muted">Pentru {legacy} abonamente livrate anterior, linkul a fost eliminat după livrare. Adaugă linkul o singură dată aici pentru verificare independentă.</p>}
    {adding&&<form className="catalog-form" onSubmit={event=>{event.preventDefault();setSaving(true);setError('');void api('line/save',{subscription:draft}).then(async()=>{if(alive.current){setDraft(empty);setAdding(false);}await load();}).catch(e=>alive.current&&setError((e as Error).message)).finally(()=>alive.current&&setSaving(false));}}>
      <label>Nume linie<input aria-label="Nume linie" required maxLength={128} value={draft.name} onChange={e=>setDraft({...draft,name:e.target.value})}/></label>
      <label>Tip linie<select aria-label="Tip linie" value={draft.type} onChange={e=>setDraft({...draft,type:e.target.value})}><option value="m3u">Listă M3U</option><option value="mac">Portal + MAC</option></select></label>
      {draft.type==='m3u'?<label>Link M3U<input aria-label="Link M3U pentru verificare" type="url" required maxLength={8192} value={draft.url} onChange={e=>setDraft({...draft,url:e.target.value})}/></label>:<><label>Portal<input aria-label="Portal pentru verificare" type="url" required maxLength={8192} value={draft.portalUrl} onChange={e=>setDraft({...draft,portalUrl:e.target.value})}/></label><label>MAC<input aria-label="MAC pentru verificare" required pattern="([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}" value={draft.macAddress} onChange={e=>setDraft({...draft,macAddress:e.target.value.toUpperCase()})}/></label></>}
      <small>Linkul și datele de acces sunt păstrate criptat până ștergi linia din platformă. Această operație nu trimite linia către dispozitive.</small><button className="primary" disabled={saving}>Salvează linia</button>
    </form>}
    <div className="check-toolbar"><label>Filtrează<select aria-label="Filtrează liniile din platformă" value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">Toate liniile</option><option value="functional">Funcționale</option><option value="unavailable">Indisponibile / expirate</option><option value="unknown">Neverificate / neconcludente</option></select></label></div>
    {visible.map(line=><article key={line.id}><div><strong>{line.name}</strong><small>{line.kind==='mac'?'Portal + MAC':'M3U'}</small></div><div className="health-result"><span className={`status health-${checking.includes(line.id)?'pending':line.healthStatus??'unknown'}`}>{checking.includes(line.id)?labels.checking:labels[line.healthStatus??'']??'Neverificată'}</span>{line.healthCheckedAt&&<small>Ultima verificare: {new Date(line.healthCheckedAt*1000).toLocaleString('ro-RO')}{line.healthExpiresAt?` · Expiră: ${line.healthExpiresAt}`:''}{line.healthChannelCount!=null?` · Canale: ${line.healthChannelCount}`:''}</small>}</div><button className="quiet" disabled={checking.includes(line.id)} onClick={()=>void check(line.id)}>Verifică acum</button><button className="quiet" onClick={()=>setRemoving(line.id)}>Șterge linia din platformă</button>
      {removing===line.id&&<div className="delete-confirm" role="group" aria-label="Confirmare ștergere linie"><p>Ștergi „{line.name}” și datele sale de acces din platformă? Livrările încă neefectuate vor fi anulate. Pentru eliminarea de pe dispozitive folosește „Șterge abonamentul” din istoricul dispozitivului. Videoclipurile descărcate rămân salvate.</p><button className="danger" onClick={()=>{void api('line/remove',{id:line.id}).then(async()=>{if(alive.current)setRemoving(null);await load();window.dispatchEvent(new Event('portal-lines-updated'));}).catch(e=>alive.current&&setError((e as Error).message));}}>Confirmă ștergerea liniei</button><button className="quiet" onClick={()=>setRemoving(null)}>Păstrează linia</button></div>}
    </article>)}
    {!visible.length&&<p className="muted">{lines.length?'Nicio linie nu corespunde filtrului ales.':'Adaugă o linie aici sau trimite un abonament către un dispozitiv. Liniile noi apar automat în această secțiune.'}</p>}
    <p className="muted">O eroare temporară sau o restricție a furnizorului asupra IP-ului serverului poate da un rezultat neconcludent. Nicio linie nu este ștearsă automat.</p>
  </section>;
}
