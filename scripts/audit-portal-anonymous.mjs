// Defensive, authenticated-owner-requested checks. No login password is used,
// no real device is targeted and no account/device configuration is changed.
import { writeFile } from 'node:fs/promises';
const base = new URL(process.argv[2] || 'https://tpx.adymedia.ro');
if (base.protocol !== 'https:' || base.username || base.password) throw new Error('HTTPS required');
const endpoint = new URL('api.php', base.href.endsWith('/') ? base : new URL(base.href + '/'));
const cookies = new Map(); const checks = [];
async function call(route, body, nonce, origin = base.origin, extra = {}) {
  const url = new URL(endpoint); url.searchParams.set('route', route);
  const headers = { Cookie: [...cookies].map(([key, value]) => key + '=' + value).join('; '), Origin: origin, ...extra };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (nonce) headers['X-Portal-CSRF'] = nonce;
  const response = await fetch(url, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(20000) });
  for (const cookie of response.headers.getSetCookie()) {
    if (!/;\s*secure\b/i.test(cookie) || !/;\s*httponly\b/i.test(cookie) || !/;\s*samesite=strict\b/i.test(cookie)) throw new Error('Session cookie flags missing');
    const item = cookie.split(';')[0]; const cut = item.indexOf('='); cookies.set(item.slice(0, cut), item.slice(cut + 1));
  }
  const data = await response.json();
  return { status: response.status, data, headers: response.headers };
}
function expect(actual, expected, label) { if (actual !== expected) throw new Error(label + ': unexpected result ' + actual); checks.push(label); }
const session = await call('session');
expect(session.status, 200, 'Anonymous session bootstrap responds without an account');
expect(session.data.user, null, 'Anonymous CSRF token does not imply login');
if (!session.headers.get('cache-control')?.includes('no-store')) throw new Error('Session response can be cached');
if (process.argv.includes('--require-hsts') && !session.headers.get('strict-transport-security')?.includes('max-age=')) throw new Error('HSTS header missing');
const nonce = session.data.csrf;
const body = { deviceId: '0'.repeat(32), id: '0'.repeat(32), code: 'ABCD2345', owner_id: 1, user: { id: 1, username: 'admin' }, subscription: { name: 'Blocked security test', type: 'm3u', url: 'https://example.invalid/security-check' } };
for (const route of ['queue','pair','delete-subscription','forget','check-subscription','check-all','line/save','line/check','line/remove','line/details','line/update','line/send','admin/create','admin/status','admin/delete','cancel','revoke','password','execute']) {
  expect((await call(route, body, nonce)).status, 401, route + ' requires account login even with a valid anonymous CSRF token');
}
expect((await call('queue', body, nonce, base.origin, { 'X-Tux-Device-Key': 'a'.repeat(64), 'X-User-Id': '1' })).status, 401, 'Device/user headers do not bypass browser login');
expect((await call('queue', body)).status, 403, 'Missing CSRF rejected');
expect((await call('queue', body, nonce, 'https://attacker.invalid')).status, 403, 'Wrong Origin rejected');
expect((await call('devices', undefined, undefined, base.origin, { Cookie: 'tuxportal_session=' + '0'.repeat(32) })).status, 401, 'Forged session cookie rejected');
expect((await call('device/poll', { protocol: 2 }, undefined, base.origin, { 'X-Tux-Device-Key': 'a'.repeat(64) })).status, 401, 'Unknown device key rejected');
expect((await call('admin/users')).status,401,'Account administration cannot be read anonymously');
const result = { ok: true, checkedAt: new Date().toISOString(), target: base.origin, checks };
if (process.argv[3] && !process.argv[3].startsWith('--')) await writeFile(process.argv[3], JSON.stringify(result, null, 2));
console.log(`Anonymous portal security checks passed (${checks.length}). No account login, real device or provider URL was used.`);
