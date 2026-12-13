// Run with the Vite dev server running. Uses an isolated headless Chrome profile.
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const profile = await mkdtemp(join(tmpdir(), 'tuxplayerx-subtitle-test-'));
const executable = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const expiry = process.argv.includes('--expiry');
const mobile = process.argv.includes('--mobile');
const portal = process.argv.includes('--portal');
const accounts = process.argv.includes('--accounts');
const remote = process.argv.includes('--remote');
const chrome = spawn(executable, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-background-networking', '--autoplay-policy=no-user-gesture-required', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
let socket;
try {
  const endpoint = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Chrome startup timed out')), 15000);
    let output = '';
    chrome.on('error', reject);
    chrome.stderr.on('data', chunk => {
      output += chunk.toString();
      const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(output);
      if (m) { clearTimeout(timeout); resolve(m[1]); }
    });
    chrome.on('exit', code => reject(new Error(`Chrome exited: ${code}`)));
  });
  socket = new WebSocket(endpoint);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let serial = 0;
  const pending = new Map();
  socket.onmessage = event => {
    const data = JSON.parse(event.data);
    if (pending.has(data.id)) {
      const { resolve, reject, timer } = pending.get(data.id);
      clearTimeout(timer); pending.delete(data.id);
      if (data.error) reject(new Error(JSON.stringify(data.error))); else resolve(data.result);
    }
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++serial;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)); }, 15000);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Emulation.setDeviceMetricsOverride', { width: mobile ? 390 : 1440, height: 900, deviceScaleFactor: 1, mobile }, sessionId);
  await send('Page.navigate', { url: `http://127.0.0.1:3000/tests/${accounts ? 'accounts' : portal ? 'portal' : remote ? 'remote' : mobile ? 'mobile-vod' : expiry ? 'expiry' : 'subtitles'}.html` }, sessionId);
  let result;
  for (let i = 0; i < 90; i++) {
    await new Promise(resolve => setTimeout(resolve, 500));
    const response = await send('Runtime.evaluate', { expression: expiry ? 'window.expiryTest' : 'window.subtitleTest', returnByValue: true }, sessionId);
    result = response.result.value;
    if (result) break;
  }
  if (process.env.SUBTITLE_SCREENSHOT) {
    const screenshot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
    await writeFile(process.env.SUBTITLE_SCREENSHOT, Buffer.from(screenshot.data, 'base64'));
  }
  if (!result?.ok) throw new Error(JSON.stringify(result || { error: 'Browser test timed out' }));
  console.log(`Browser ${expiry ? 'expiry' : 'subtitle'} checks passed (${result.checks.length}):\n${result.checks.join('\n')}`);
  await send('Browser.close');
} finally {
  socket?.close();
  chrome.kill();
  await new Promise(resolve => chrome.exitCode !== null ? resolve() : chrome.once('exit', resolve));
  // Only the fresh isolated profile created above is removed.
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
