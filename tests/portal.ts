// UI checks use test-only account data; no real portal or provider is contacted.
const checks: string[] = [];
const calls: { route: string; body: Record<string, unknown> }[] = [];
type Line = { id:string;name:string;kind:string;healthStatus?:string;healthCheckedAt?:number;healthChannelCount?:number };
const state = { hangNext: false, lines: [] as Line[], loggedIn: false, devices: [] as { id: string; name: string; platform: string; lastSeen: number }[], commands: [] as { id: string; name: string; kind: string; status: string; createdAt: number; healthStatus?: string; healthCheckedAt?: number }[] };
window.fetch = async (input, init) => {
  const url = new URL(String(input)); const route = url.searchParams.get('route')!;
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  calls.push({ route, body });
  const response = (data: unknown, status = 200) => Promise.resolve(Response.json(data, { status }));
  if (route === 'session') return response({ user: state.loggedIn ? { username: 'owner' } : null, csrf: 'test-csrf' });
  if (route === 'login') {
    if (body.password !== 'correct-password') return response({ error: 'Date de autentificare incorecte.' }, 401);
    state.loggedIn = true; return response({ user: { username: 'owner' }, csrf: 'test-csrf' });
  }
  if (!state.loggedIn) return response({ error: 'Sesiune expirată.' }, 401);
  if (route === 'devices') return response({ devices: state.devices });
  if (route === 'lines') return response({ lines: state.lines, legacyCount: 0 });
  if (route === 'line/save') { const sub=body.subscription; state.lines.unshift({id:'independent',name:sub.name,kind:sub.type});return response({id:'independent'},201); }
  if (route === 'line/check') { if(state.hangNext){state.hangNext=false;return new Promise((_resolve,reject)=>init!.signal!.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true}));} const line=state.lines.find(item=>item.id===body.id)!;line.healthStatus='checking';await wait(800);line.healthStatus=line.kind==='mac'?'unavailable':'functional';line.healthCheckedAt=Date.now()/1000;line.healthChannelCount=3;return response({health:{status:line.healthStatus,channelCount:3}}); }
  if (route === 'line/details') {const line=state.lines.find(item=>item.id===body.id)!;return response({subscription:{name:line.name,type:line.kind,url:'https://example.test/original.m3u',portalUrl:'',macAddress:'',isDefault:false}});}
  if (route === 'line/update') {const line=state.lines.find(item=>item.id===body.id)!;line.name=body.subscription.name;line.kind=body.subscription.type;line.healthStatus=undefined;return response({ok:true});}
  if (route === 'line/send') return response({id:'catalogue-delivery',alreadySent:false});
  if (route === 'line/remove') {state.lines=state.lines.filter(item=>item.id!==body.id);return response({ok:true});}
  if (route === 'commands') return response({ commands: state.commands.filter(item=>!['delete_pending','deleted'].includes(item.status)), pendingDeletions: state.commands.filter(item=>item.status==='delete_pending').length });
  if (route === 'pair') { state.devices = [{ id: 'a'.repeat(32), name: 'Living room TV', platform: 'android', lastSeen: Date.now() / 1000 }]; return response({ ok: true }); }
  if (route === 'queue') { const sub = body.subscription; state.lines.unshift({id:String(state.lines.length+1),name:sub.name,kind:sub.type}); state.commands.unshift({ id: String(state.commands.length + 1), name: sub.name, kind: sub.type, status: 'pending', createdAt: Date.now() / 1000 }); return response({ id: '1' }, 201); }
  if (route === 'cancel') { state.commands.find(item => item.id === body.id)!.status = 'cancelled'; return response({ ok: true }); }
  if (route === 'delete-subscription') { state.commands.find(item => item.id === body.id)!.status = 'delete_pending'; return response({ ok: true }); }
  if (route === 'forget') { state.commands = state.commands.filter(item => item.id !== body.id); return response({ ok: true }); }
  if (route === 'check-subscription' || route === 'check-all') { for (const item of state.commands) if (route === 'check-all' || item.id === body.id) item.healthStatus = 'pending'; return response({ queued: 1 }); }
  if (route === 'revoke') { state.devices = []; return response({ ok: true }); }
  if (route === 'logout') { state.loggedIn = false; return response({ ok: true }); }
  throw new Error('Unexpected mocked route');
};
const nativeTimeout=window.setTimeout.bind(window);
window.setTimeout=((handler:TimerHandler,delay?:number,...args:unknown[])=>nativeTimeout(handler,delay===25000&&state.hangNext?300:delay,...args)) as typeof window.setTimeout;
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until<T>(read: () => T, label: string): Promise<NonNullable<T>> {
  for (let i = 0; i < 100; i++) { const result = read(); if (result) return result as NonNullable<T>; await wait(50); }
  throw new Error('Timed out: ' + label);
}
const button = (text: string) => Array.from(document.querySelectorAll('button')).find(item => item.textContent?.trim() === text);
async function click(text: string) { const item = await until(() => button(text), text); item.click(); await wait(100); }
function value(input: HTMLInputElement, text: string) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text); input.dispatchEvent(new Event('input', { bubbles: true })); }
function assert(ok: unknown, label: string) { if (!ok) throw new Error(label); checks.push(label); }
async function run() {
  await import('../portal/src/main');
  await until(() => button('Intră în cont') && !button('Intră în cont')!.disabled, 'login');
  assert(!document.body.textContent?.includes('Adaugă un abonament'), 'Portal requires login before showing device configuration');
  assert(!document.body.textContent?.includes('Contul este creat la instalarea'), 'Login omits installation-account helper text');
  value(document.querySelector('input[autocomplete="username"]')!, 'owner');
  value(document.querySelector('input[type="password"]')!, 'wrong-password'); await wait(40); await click('Intră în cont');
  assert(document.querySelector('[role="alert"]')?.textContent?.includes('incorecte'), 'Invalid login is explained without exposing account details');
  value(document.querySelector('input[type="password"]')!, 'correct-password'); await wait(40); await click('Intră în cont');
  await until(() => document.body.textContent?.includes('Primul tău dispozitiv'), 'empty devices');
  assert(true, 'Account starts with an actionable empty device state');
  assert(document.body.textContent?.includes('Dispozitivele pot fi închise sau neasociate'), 'Independent line catalogue is available before any device is paired');
  await click('Adaugă o linie pentru verificare');
  value(document.querySelector('[aria-label="Nume linie"]')!, 'Independent line');
  value(document.querySelector('[aria-label="Link M3U pentru verificare"]')!, 'https://example.test/independent.m3u');await wait(40);await click('Salvează linia');
  await click('Verifică acum');
  assert(document.body.textContent?.includes('Se verifică…'), 'Line check displays progress without reloading the page');
  await until(()=>document.body.textContent?.includes('Funcțională'),'independent automatic result');
  assert(!calls.filter(item=>item.route==='line/check').at(-1)!.body.deviceId,'Independent line checks require no device identifier');
  assert(!button('Verifică toate liniile'), 'Only explicit per-line verification is offered');
  state.hangNext=true;await click('Verifică acum');
  await until(()=>document.body.textContent?.includes('a depășit 25 de secunde'),'finite check timeout');
  assert(!button('Verifică acum')!.disabled,'A stalled check ends with an error and re-enables manual verification');
  const checksAfterTimeout=calls.filter(item=>item.route==='line/check').length;const loadsAfterTimeout=calls.filter(item=>item.route==='lines').length;
  await wait(1200);
  assert(calls.filter(item=>item.route==='line/check').length===checksAfterTimeout&&calls.filter(item=>item.route==='lines').length===loadsAfterTimeout,'Idle catalogue never polls or retries checks automatically');
  await click('Șterge linia din platformă');await click('Confirmă ștergerea liniei');
  await until(()=>!document.body.textContent?.includes('Independent line'),'platform line removed');
  assert(!calls.some(item=>item.route==='delete-subscription'),'Removing an independent platform line does not issue device deletion commands');
  await click('Asociază dispozitiv');
  value(document.querySelector('input[placeholder="ABCD-2345"]')!, 'ABCD-2345'); await wait(40); await click('Asociază');
  await until(() => document.querySelector('input[placeholder="De exemplu: TV acasă"]'), 'paired device');
  assert(document.body.textContent?.includes('Living room TV'), 'Pairing code associates a selectable target device');
  value(document.querySelector('input[placeholder="De exemplu: TV acasă"]')!, 'My M3U');
  value(document.querySelector('input[type="url"]')!, 'https://example.test/get.php?username=u&password=p'); await wait(40); await click('Trimite către Living room TV');
  const sent = calls.filter(item => item.route === 'queue').at(-1)!;
  assert(sent.body.deviceId === 'a'.repeat(32) && (sent.body.subscription as { type: string }).type === 'm3u', 'M3U is sent only to the selected device');
  assert(document.body.textContent?.includes('Așteaptă dispozitivul'), 'Queued subscriptions show pending delivery rather than claiming success on device');
  assert((document.querySelector('input[type="url"]') as HTMLInputElement).value === '', 'Playlist credentials are cleared from the form after submission');
  await click('Anulează'); assert(document.body.textContent?.includes('Anulat'), 'Pending configuration can be cancelled');
  await click('Portal + MAC');
  value(document.querySelector('input[placeholder="De exemplu: TV acasă"]')!, 'My MAC portal');
  value(document.querySelector('input[type="url"]')!, 'https://example.test/c/');
  value(document.querySelector('input[placeholder="00:1A:79:12:34:56"]')!, '00:1a:79:00:00:01'); await wait(40); await click('Trimite către Living room TV');
  assert((calls.filter(item => item.route === 'queue').at(-1)!.body.subscription as { macAddress: string }).macAddress === '00:1A:79:00:00:01', 'Portal and provider MAC are submitted together');
  await until(()=>button('Verifică acum'),'catalogue receives sent lines');
  const savedRow=Array.from(document.querySelectorAll('.line-catalog article')).find(row=>row.textContent?.includes('My M3U'))!;
  const actions = Array.from(savedRow.querySelectorAll<HTMLButtonElement>('.line-actions button'));
  assert(actions.length === 4 && actions.every(b => b.querySelector('svg') && b.offsetHeight >= 36 &&
    b.scrollWidth <= b.clientWidth + 1 && b.getBoundingClientRect().right <= savedRow.getBoundingClientRect().right + 1),
    'All four action buttons fit the line and include icons');
  assert(new Set(actions.map(b => getComputedStyle(b).backgroundColor)).size === 4, 'Actions have distinct button colors');
  Array.from(savedRow.querySelectorAll('button')).find(item=>item.textContent==='Editează')!.click();
  await until(()=>document.querySelector('[aria-label="Link M3U pentru verificare"]'),'owned source editor');
  value(document.querySelector('[aria-label="Link M3U pentru verificare"]')!,'https://example.test/changed.m3u');await wait(40);await click('Salvează modificările');
  assert(calls.some(item=>item.route==='line/update'&&(item.body.subscription as {url:string}).url==='https://example.test/changed.m3u'),'Saved lines can be edited without sending automatically');
  const sendRow=Array.from(document.querySelectorAll('.line-catalog article')).find(row=>row.textContent?.includes('My M3U'))!;
  Array.from(sendRow.querySelectorAll('button')).find(item=>item.textContent==='Trimite către dispozitiv')!.click();await wait(100);await click('Trimite linia salvată');
  const savedSend=calls.find(item=>item.route==='line/send')!;
  assert(savedSend.body.deviceId==='a'.repeat(32)&&!savedSend.body.subscription&&document.body.textContent?.includes('Linie trimisă'),'Stored line is sent by identifier only to the selected paired device');

  await click('Verifică acum');
  await until(()=>document.body.textContent?.includes('Indisponibilă la verificare'),'automatic first result');
  assert(!document.querySelector('.line-catalog article:last-of-type')?.textContent?.includes('Funcțională'),'Checking one line does not start another line');
  const remaining=Array.from(document.querySelectorAll<HTMLButtonElement>('.line-catalog article')).find(row=>row.textContent?.includes('My M3U'))!.querySelector<HTMLButtonElement>('button')!;remaining.click();
  await until(()=>document.body.textContent?.includes('Funcțională'),'second manual result');
  assert(calls.filter(item=>item.route==='line/check').length===4,'Each line is checked only after its own button is pressed and shows its result without refresh');
  assert(document.body.textContent?.includes('Ultima verificare:'),'Health result includes last-check time');
  const filter=document.querySelector<HTMLSelectElement>('[aria-label="Filtrează liniile din platformă"]')!;
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')!.set!.call(filter,'unavailable');filter.dispatchEvent(new Event('change',{bubbles:true}));await wait(100);
  assert(document.querySelectorAll('.line-catalog article').length===1,'Unavailable platform lines can be filtered for removal');
  await click('Șterge abonamentul');
  assert(!calls.some(item => item.route === 'delete-subscription') && document.body.textContent?.includes('Videoclipurile descărcate rămân salvate'), 'Deletion requires confirmation and explains offline videos are retained');
  await click('Confirmă ștergerea');
  assert(!document.querySelector('.device-content .history')?.textContent?.includes('My MAC portal'),'Deletion removes the portal entry immediately while device is offline');
  assert(document.body.textContent?.includes('se aplică automat când dispozitivul se conectează'),'Deletion needs no approval in the application');
  await wait(1100);
  assert(!document.querySelector('.device-content .history')?.textContent?.includes('My MAC portal'),'Pending device deletion cannot reappear in portal history');
  state.commands[0].status = 'deleted';
  state.devices[0].name = '<img src=x onerror="window.__portalXss=1">';
  document.querySelector<HTMLButtonElement>('[aria-label="Actualizează dispozitivele"]')!.click(); await wait(150);
  assert(document.body.textContent?.includes('<img src=x') && !document.querySelector('img[onerror]') && !(window as unknown as { __portalXss?: number }).__portalXss, 'Untrusted device names render as text and cannot inject event handlers');
  await click('Revocă asocierea acestui dispozitiv');
  assert(button('Confirmă revocarea') && document.body.textContent?.includes('vor rămâne disponibile'), 'Device revocation requires confirmation and explains local data retention');
  await click('Confirmă revocarea');
  assert(document.body.textContent?.includes('Primul tău dispozitiv'), 'Revoked device disappears from account');
  assert(document.documentElement.scrollWidth <= window.innerWidth + 2, 'Portal layout fits the current screen width');
  state.loggedIn = false;
  await click('Ieșire');
  await until(() => button('Intră în cont'), 'expired session sign-in');
  assert(!document.body.textContent?.includes('Adaugă un abonament'), 'Expired authentication clears privileged portal UI');
  (window as unknown as { subtitleTest: unknown }).subtitleTest = { ok: true, checks };
}
run().catch(error => { (window as unknown as { subtitleTest: unknown }).subtitleTest = { ok: false, error: String(error), checks }; });
