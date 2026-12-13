// UI checks use test-only account data; no real portal or provider is contacted.
const checks: string[] = [];
const calls: { route: string; body: Record<string, unknown> }[] = [];
const state = { loggedIn: false, devices: [] as { id: string; name: string; platform: string; lastSeen: number }[], commands: [] as { id: string; name: string; kind: string; status: string; createdAt: number }[] };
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
  if (route === 'devices') return response({ devices: state.devices });
  if (route === 'commands') return response({ commands: state.commands });
  if (route === 'pair') { state.devices = [{ id: 'a'.repeat(32), name: 'Living room TV', platform: 'android', lastSeen: Date.now() / 1000 }]; return response({ ok: true }); }
  if (route === 'queue') { const sub = body.subscription; state.commands.unshift({ id: String(state.commands.length + 1), name: sub.name, kind: sub.type, status: 'pending', createdAt: Date.now() / 1000 }); return response({ id: '1' }, 201); }
  if (route === 'cancel') { state.commands.find(item => item.id === body.id)!.status = 'cancelled'; return response({ ok: true }); }
  if (route === 'revoke') { state.devices = []; return response({ ok: true }); }
  if (route === 'logout') { state.loggedIn = false; return response({ ok: true }); }
  throw new Error('Unexpected mocked route');
};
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
  value(document.querySelector('input[autocomplete="username"]')!, 'owner');
  value(document.querySelector('input[type="password"]')!, 'wrong-password'); await wait(40); await click('Intră în cont');
  assert(document.querySelector('[role="alert"]')?.textContent?.includes('incorecte'), 'Invalid login is explained without exposing account details');
  value(document.querySelector('input[type="password"]')!, 'correct-password'); await wait(40); await click('Intră în cont');
  await until(() => document.body.textContent?.includes('Primul tău dispozitiv'), 'empty devices');
  assert(true, 'Account starts with an actionable empty device state');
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
  await click('Revocă asocierea acestui dispozitiv');
  assert(button('Confirmă revocarea') && document.body.textContent?.includes('vor rămâne disponibile'), 'Device revocation requires confirmation and explains local data retention');
  await click('Confirmă revocarea');
  assert(document.body.textContent?.includes('Primul tău dispozitiv'), 'Revoked device disappears from account');
  assert(document.documentElement.scrollWidth <= window.innerWidth + 2, 'Portal layout fits the current screen width');
  (window as unknown as { subtitleTest: unknown }).subtitleTest = { ok: true, checks };
}
run().catch(error => { (window as unknown as { subtitleTest: unknown }).subtitleTest = { ok: false, error: String(error), checks }; });
