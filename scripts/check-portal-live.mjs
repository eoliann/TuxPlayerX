// Opt-in check against the owner's deployed portal. Creates and removes one
// temporary device; never uses real IPTV sources or sends Telegram messages.
import { readFile } from 'node:fs/promises';
const access = JSON.parse(await readFile(process.argv[2], 'utf8'));
const origin = new URL(access.url).origin;
if (new URL(access.url).protocol !== 'https:') throw new Error('Production check requires HTTPS');
const cookies = new Map(); let csrf = ''; let device;
async function call(route, body, key, browser = false) {
  const url = new URL(access.url.replace(/\/$/, '') + '/api.php'); url.searchParams.set('route', route);
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (key) headers['X-Tux-Device-Key'] = key;
  if (browser) { headers.Origin = origin; headers['X-Portal-CSRF'] = csrf; headers.Cookie = Array.from(cookies, ([key, value]) => key + '=' + value).join('; '); }
  const response = await fetch(url, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(20000) });
  if (browser) for (const cookie of response.headers.getSetCookie()) { const entry = cookie.split(';')[0]; const index = entry.indexOf('='); cookies.set(entry.slice(0, index), entry.slice(index + 1)); }
  if (!response.ok) throw new Error(`Portal check failed at ${route}: HTTP ${response.status}`);
  const result = await response.json();
  if (browser && result.csrf) csrf = result.csrf;
  return result;
}
try {
  await call('session', undefined, undefined, true);
  await call('login', { username: access.username, password: access.password }, undefined, true);
  device = await call('device/register', { name: 'Temporary integration validation', platform: 'windows' });
  await call('pair', { code: device.pairCode }, undefined, true);
  for (const subscription of [
    { name: 'Temporary M3U check', type: 'm3u', url: 'https://example.test/get.php?username=test&password=test', isDefault: false },
    { name: 'Temporary MAC check', type: 'mac', portalUrl: 'https://example.test/c/', macAddress: '00:1A:79:00:00:01', isDefault: false },
  ]) {
    const queued = await call('queue', { deviceId: device.deviceId, subscription }, undefined, true);
    const delivery = await call('device/poll', { protocol: 2 }, device.deviceKey);
    if (!delivery.paired || delivery.commands.length !== 1 || delivery.commands[0].id !== queued.id || delivery.commands[0].subscription.type !== subscription.type) throw new Error('Unexpected delivery response');
    await call('device/ack', { id: queued.id, status: 'applied' }, device.deviceKey);
    if ((await call('device/poll', {}, device.deviceKey)).commands.length) throw new Error('Acknowledged command was delivered again');
    await call('check-subscription', { deviceId: device.deviceId, id: queued.id }, undefined, true);
    if ((await call('device/poll', {}, device.deviceKey)).commands.length) throw new Error('Legacy client received an unsupported check');
    const check = (await call('device/poll', { protocol: 2 }, device.deviceKey)).commands[0];
    if (check?.action !== 'check' || check.targetId !== queued.id || check.subscription) throw new Error('Check command leaked or replaced a source');
    await call('device/ack', { id: check.id, status: 'applied', health: { status: 'functional', channelCount: 3, expiresAt: '2027-12-19' } }, device.deviceKey);
    const historyEndpoint = new URL(access.url.replace(/\/$/, '') + '/api.php');
    historyEndpoint.searchParams.set('route', 'commands'); historyEndpoint.searchParams.set('deviceId', device.deviceId);
    const historyResponse = await fetch(historyEndpoint, { headers: { Cookie: Array.from(cookies, ([key,value]) => key + '=' + value).join('; ') }, signal: AbortSignal.timeout(20000) });
    const history = await historyResponse.json();
    if (!historyResponse.ok || !history.commands.some(row => row.id === queued.id && row.healthStatus === 'functional' && row.healthChannelCount === 3)) throw new Error('Health result missing');
    await call('delete-subscription', { deviceId: device.deviceId, id: queued.id }, undefined, true);
    if ((await call('device/poll', {}, device.deviceKey)).commands.length) throw new Error('Legacy client received an unsupported deletion');
    const removal = (await call('device/poll', { protocol: 2 }, device.deviceKey)).commands[0];
    if (removal?.action !== 'delete' || removal.targetId !== queued.id || removal.subscription) throw new Error('Unexpected deletion command');
    await call('device/ack', { id: removal.id, status: 'applied' }, device.deviceKey);
    await call('forget', { deviceId: device.deviceId, id: queued.id }, undefined, true);
  }
  console.log('Live HTTPS portal verified: login, pairing, M3U/MAC delivery, typed checks, health results, deletion, history removal and legacy-client isolation.');
} finally {
  if (device) { await call('device/disconnect', {}, device.deviceKey); console.log('Temporary validation device and its delivery history removed.'); }
  if (csrf) await call('logout', {}, undefined, true);
}
