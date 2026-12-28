// Headless Chrome over --remote-debugging-pipe with the unpacked extension loaded.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
export const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function launch(EXT, WORK, { loadExtension = true, keep = false } = {}) {
  const prof = path.join(WORK, 'prof');
  const dl = path.join(WORK, 'dl');
  if (!keep) for (const d of [prof, dl]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  fs.mkdirSync(path.join(prof, 'Default'), { recursive: true });
  fs.mkdirSync(dl, { recursive: true });
  if (!keep) fs.writeFileSync(path.join(prof, 'Default', 'Preferences'), JSON.stringify({
    download: { default_directory: dl, prompt_for_download: false, directory_upgrade: true }
  }));
  const chrome = spawn(CHROME, [
    '--headless=new', `--user-data-dir=${prof}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
    '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required', 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const out = chrome.stdio[3], inp = chrome.stdio[4];
  let seq = 0, buf = '';
  const pending = new Map();
  const logs = [];
  inp.on('data', d => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\0')) >= 0) {
      const msg = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id); pending.delete(msg.id);
        msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        logs.push(`EXCEPTION ${msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text}`);
      } else if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(msg.params.type)) {
        logs.push(`console.${msg.params.type}: ${msg.params.args.map(a => a.value ?? a.description).join(' ')}`);
      }
    }
  });
  const cdp = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    out.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
  });
  async function evalIn(sessionId, expr) {
    const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
  async function attach(targetId) {
    const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
    await cdp('Runtime.enable', {}, sessionId);
    return sessionId;
  }
  async function open(url) {
    const { targetId } = await cdp('Target.createTarget', { url });
    await sleep(800);
    const s = await attach(targetId);
    // On a busy machine the page can take longer than that.
    for (let i = 0; i < 50; i++) {
      const ok = await evalIn(s, `document.readyState !== 'loading' && location.href !== 'about:blank' && (location.protocol !== 'chrome-extension:' || !!chrome.runtime)`).catch(() => false);
      if (ok) break;
      await sleep(200);
    }
    return s;
  }
  let extId = null;
  if (loadExtension) {
    ({ id: extId } = await cdp('Extensions.loadUnpacked', { path: EXT }));
    await sleep(1500);
  }
  return { cdp, evalIn, attach, open, logs, extId, dl, kill: () => chrome.kill(), exited: new Promise(r => chrome.once('exit', r)) };
}
