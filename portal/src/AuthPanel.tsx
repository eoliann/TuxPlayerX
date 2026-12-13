import React, { useEffect, useRef, useState } from 'react';
type Session={user:{username:string;role?:string}|null;csrf:string};
type Api=<T>(route:string,body?:unknown)=>Promise<T>;
export function AuthPanel({api,onSession,enabled,initialError}:{api:Api;onSession:(value:Session)=>void;enabled:boolean;initialError:string}){
  const [mode,setMode]=useState('login'),[username,setUsername]=useState(''),[email,setEmail]=useState(''),[password,setPassword]=useState(''),[again,setAgain]=useState(''),[token,setToken]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');const consumed=useRef(false);
  useEffect(()=>{
    if(consumed.current||!enabled)return;consumed.current=true;
    const match=window.location.hash.match(/^#(verify|reset)=([a-f0-9]{64})$/);if(!match)return;
    window.history.replaceState(null,'',window.location.pathname+window.location.search);
    if(match[1]==='reset'){setToken(match[2]);setMode('reset');return;}
    setBusy(true);void api('verify-email',{token:match[2]}).then(()=>setNotice('Adresa de e-mail este confirmată. Te poți autentifica.')).catch(e=>setError((e as Error).message)).finally(()=>setBusy(false));
  },[enabled]);
  const change=(next:string)=>{setMode(next);setPassword('');setAgain('');setError('');setNotice('');};
  const submit=async()=>{
    setBusy(true);setError('');setNotice('');try{
      if(mode==='login'){onSession(await api<Session>('login',{username,password}));return;}
      if(mode==='register'){
        if(password!==again)throw Error('Parolele nu coincid.');
        await api('register',{username,email,password});setNotice('Dacă datele sunt disponibile, vei primi un link de confirmare prin e-mail. Verifică și folderul Spam.');setMode('login');
      }else if(mode==='reset'){
        if(password!==again)throw Error('Parolele nu coincid.');
        const result=await api<{csrf:string}>('reset-password',{token,password});onSession({user:null,csrf:result.csrf});setToken('');setMode('login');setNotice('Parola a fost actualizată. Autentifică-te cu noua parolă.');
      }else{
        await api(mode==='forgot'?'forgot-password':'resend-verification',{email});setNotice('Dacă există un cont eligibil, vei primi un e-mail. Verifică și folderul Spam.');
      }
    }catch(e){setError((e as Error).message);}finally{setBusy(false);setPassword('');setAgain('');}
  };
  const title=mode==='login'?'Autentificare':mode==='register'?'Creează cont':mode==='reset'?'Alege o parolă nouă':mode==='forgot'?'Recuperare parolă':'Retrimite confirmarea';
  return <form className="panel login-form" onSubmit={e=>{e.preventDefault();void submit();}}><h2>{title}</h2>
    {(error||initialError)&&<div className="alert error" role="alert">{error||initialError}</div>}{notice&&<div className="alert success" role="status">{notice}</div>}
    {(mode==='login'||mode==='register')&&<label>Nume de utilizator<input autoComplete="username" required minLength={mode==='register'?3:undefined} maxLength={64} value={username} onChange={e=>setUsername(e.target.value)}/></label>}
    {['register','forgot','resend'].includes(mode)&&<label>Adresa de e-mail<input aria-label="E-mail cont" type="email" autoComplete="email" required maxLength={254} value={email} onChange={e=>setEmail(e.target.value)}/></label>}
    {['login','register','reset'].includes(mode)&&<label>{mode==='reset'?'Parola nouă':'Parolă'}<input type="password" autoComplete={mode==='login'?'current-password':'new-password'} required minLength={mode==='login'?undefined:15} value={password} onChange={e=>setPassword(e.target.value)}/></label>}
    {['register','reset'].includes(mode)&&<><label>Confirmă parola<input aria-label="Confirmă parola" type="password" autoComplete="new-password" required minLength={15} value={again} onChange={e=>setAgain(e.target.value)}/></label><small>Minimum 15 caractere. Folosește o parolă unică. Contul se activează după confirmarea e-mailului.</small></>}
    <button className="primary" disabled={busy||!enabled}>{busy?'Se verifică…':mode==='login'?'Intră în cont':mode==='register'?'Înregistrează contul':mode==='reset'?'Salvează parola nouă':'Trimite e-mail'}</button>
    <div className="auth-links">{mode==='login'?<><button type="button" className="quiet" disabled={busy} onClick={()=>change('register')}>Creează cont</button><button type="button" className="quiet" disabled={busy} onClick={()=>change('forgot')}>Am uitat parola</button><button type="button" className="quiet" disabled={busy} onClick={()=>change('resend')}>Retrimite confirmarea</button></>:<button type="button" className="quiet" disabled={busy} onClick={()=>change('login')}>Înapoi la autentificare</button>}</div>
  </form>;
}
