// The unpacked extension in real (headless) Chrome with a temporary profile.
// node tests/e2e.mjs <work folder>   Screenshots are saved there.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from './harness.mjs';

const EXT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const WORK = path.resolve(process.argv[2]);
let fails = 0;
function ok(name, pass, detail = '') {
  if (!pass) fails++;
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${pass ? '' : ` ${JSON.stringify(detail)}`}`);
}
const until = async (f, ms = 8000) => {
  for (const end = Date.now() + ms; ;) { const v = await f().catch(() => null); if (v || Date.now() > end) return v; await sleep(150); }
};

const server = http.createServer((q, r) => { r.setHeader('Content-Type', 'text/html'); r.end(`<title>${q.headers.host}</title>hello`); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const at = (host) => `http://${host}.localhost:${server.address().port}/`;

const c = await launch(EXT, WORK);
try {
  const { cdp, evalIn } = c;
  const page = (f) => `chrome-extension://${c.extId}/${f}`;
  const swTarget = await until(async () => (await cdp('Target.getTargets')).targetInfos.find((t) => t.type === 'service_worker' && t.url.includes(c.extId)));
  const sw = await c.attach(swTarget.targetId);
  const inSw = (e) => evalIn(sw, e);
  ok('service worker starts', (await inSw('chrome.runtime.getManifest().version')) === JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'))).version);
  ok('idle check works in this Chrome', ['active', 'idle', 'locked'].includes(await inSw('chrome.idle.queryState(60)')));
  // The rest must not depend on whether someone is using this computer.
  await inSw(`chrome.idle.queryState = async () => 'active'; 0`);

  const current = () => inSw('getCurrent().then(c => c?.domain ?? null)');
  await c.open(at('one'));
  ok('counts the open website', (await until(async () => (await current()) === 'one.localhost')), await current());
  await sleep(2000);
  await c.open(at('two'));
  ok('switches with the tab', (await until(async () => (await current()) === 'two.localhost')), await current());
  const one = await inSw(`getDays().then(d => d[dayKey(Date.now())]['one.localhost'])`);
  ok('records about the right time', one > 1500 && one < 6000, one);

  // A real toolbar popup.
  await inSw('chrome.windows.getLastFocused().then(w => chrome.action.openPopup({ windowId: w.id }))');
  const popTarget = await until(async () => (await cdp('Target.getTargets')).targetInfos.find((t) => t.url === page('popup.html')));
  ok('popup opens', !!popTarget);
  if (popTarget) {
    const pop = await c.attach(popTarget.targetId);
    ok('popup is seen as open', await inSw('isPopupOpen()'));
    ok('timer runs while the popup is open', await until(() => evalIn(pop, `!!document.querySelector('.row[data-domain="two.localhost"] .live')`)));
    console.log('INFO window focused with popup open:', await inSw('chrome.windows.getLastFocused().then(w => w.focused)'));
    await cdp('Target.closeTarget', { targetId: popTarget.targetId });
    ok('popup close is noticed', await until(async () => !(await inSw('isPopupOpen()'))));
  }

  // Sample history for the views.
  await inSw(`(async () => {
    const names = ['youtube.com','github.com','mail.google.com','a-very-long-subdomain.of-some-documentation-website.example.org','reddit.com','docs.python.org','news.ycombinator.com','wikipedia.org','claude.ai','example.com','eleventh.com'];
    const days = {}, base = [95, 62, 31, 18, 14, 9, 7, 5, 4, 2, 1];
    rangeKeys('week', {}).forEach((k, i) => { days[k] = Object.fromEntries(names.map((n, j) => [n, base[j] * 60000 * [1, 1.6, 0.4, 0, 2.2, 0.9, 1.2][i]])); });
    await serialize(() => chrome.storage.local.set({ days, archive: { 'archived.com': 500 * 60000 }, settings: { idleSeconds: 60, limits: { 'youtube.com': 60, 'github.com': 90 } } }));
  })()`);

  const shot = async (s, name, width, height, dark) => {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false }, s);
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] }, s);
    await sleep(150);
    fs.writeFileSync(path.join(WORK, `${name}.png`), Buffer.from((await cdp('Page.captureScreenshot', {}, s)).data, 'base64'));
  };
  const size = (s) => evalIn(s, '[document.documentElement.scrollWidth, document.body.scrollHeight]');

  const p = await c.open(page('popup.html'));
  await until(() => evalIn(p, `document.querySelectorAll('.row').length === 10`));
  ok('top 10 only', (await evalIn(p, `document.querySelectorAll('.row').length`)) === 10);
  ok('limit reached is marked', (await evalIn(p, `[...document.querySelectorAll('.row')].slice(0, 2).map(r => [r.classList.contains('over'), r.querySelector('.limit').textContent]).join()`)) === 'true,over 1h limit,false,1h 30m limit');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 360, height: 600, deviceScaleFactor: 2, mobile: false }, p);
  const credit = `document.querySelector('.credit')?.textContent === 'Experimented by 53Z4N' && document.querySelector('.credit').offsetHeight > 0`;
  ok('credit in the popup', await evalIn(p, credit));
  ok('chart hidden for today', await evalIn(p, `$('chart-box').hidden`));
  await shot(p, 'popup-today', 360, 600);
  await evalIn(p, `document.querySelector('[data-range=week]').click()`);
  const bars = await evalIn(p, `[...document.querySelectorAll('.column')].map(b => b.offsetHeight)`);
  ok('chart has 7 days, highest on the right day', bars.length === 7 && Math.max(...bars) === bars[2] && bars[3] === 0, bars);
  ok('chart total matches the list total', await evalIn(p, `(() => { const t = computeTotals().sum; const s = rangeKeys('week', state.days, Date.now()).flatMap(k => Object.values(state.days[k] || {})).reduce((a, b) => a + b, 0); return Math.abs(t - s) < 60000 })()`));
  await evalIn(p, `document.querySelectorAll('.day')[2].focus()`);
  ok('chart tooltip', /: \d+h \d\dm$/.test(await evalIn(p, `$('tip').hidden ? '' : $('tip').textContent`)));
  await shot(p, 'popup-week', 360, 600);
  await shot(p, 'popup-week-dark', 360, 600, true);
  let [w, h] = await size(p);
  ok('7-day view fits in a popup', w <= 360 && h <= 600, [w, h]);
  await evalIn(p, `document.querySelector('.remove').click()`);
  [w, h] = await size(p);
  ok('and with the reset question', w <= 360 && h <= 600, [w, h]);
  await shot(p, 'popup-confirm', 360, 600);
  await evalIn(p, `$('confirm-yes').click()`);
  ok('site reset from the popup', await until(() => evalIn(p, `!document.querySelector('.row[data-domain="youtube.com"]')`)));
  await evalIn(p, `document.querySelector('[data-range=all]').click()`);
  ok('all time includes the archive', await evalIn(p, `document.querySelector('.row[data-domain="archived.com"] .time').textContent === '8h 20m'`));
  ok('website icons load', await until(() => evalIn(p, `[...document.querySelectorAll('.icon')].every(i => i.complete && i.naturalWidth > 0)`)));

  // Settings page
  await evalIn(p, `$('open-settings').click()`);
  const optTarget = await until(async () => (await cdp('Target.getTargets')).targetInfos.find((t) => t.url === page('options.html')));
  ok('settings open from the popup', !!optTarget);
  const o = optTarget ? await c.attach(optTarget.targetId) : await c.open(page('options.html'));
  const message = (re) => until(async () => re.test(await evalIn(o, `$('message').hidden ? '' : $('message').textContent`)));
  await until(() => evalIn(o, `document.querySelectorAll('#limits li').length === 2`));
  await evalIn(o, `$('limit-site').value = 'https://www.Example.com/page'; $('limit-hours').value = 0; $('limit-minutes').value = 45; $('limit-form').requestSubmit()`);
  ok('limit saved', await message(/^Limit for example\.com saved: 45m a day\.$/));
  await evalIn(o, `$('limit-site').value = 'nonsense'; $('limit-form').requestSubmit()`);
  ok('bad website refused', await message(/^Enter a website/));
  await evalIn(o, `document.querySelector('[aria-label="Remove the limit for github.com"]').click()`);
  ok('limit removed', await message(/github\.com removed/));
  await evalIn(o, `$('idle').value = '300'; $('idle').dispatchEvent(new Event('change'))`);
  ok('pause time saved', (await message(/^Pause time saved/)) && (await inSw('getSettings().then(s => s.idleSeconds)')) === 300);
  ok('credit in the settings', await evalIn(o, credit));
  await shot(o, 'settings', 900, 860);
  await shot(o, 'settings-dark', 900, 860, true);

  // Backup: save the real file, wipe everything, restore it through the file picker.
  const before = await inSw('chrome.storage.local.get(["days","archive","settings"]).then(JSON.stringify)');
  await cdp('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: c.dl });
  await evalIn(o, `$('export').click()`);
  const file = await until(async () => fs.readdirSync(c.dl).find((f) => /^website-time-tracker-\d{4}-\d\d-\d\d\.json$/.test(f)));
  ok('backup file saved', !!file, fs.readdirSync(c.dl));
  await inSw(`handlers.reset({ scope: 'all' })`);
  const { root } = await cdp('DOM.getDocument', {}, o);
  const { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector: '#file' }, o);
  const junk = path.join(WORK, 'junk.json'); fs.writeFileSync(junk, '{"a":');
  await cdp('DOM.setFileInputFiles', { nodeId, files: [junk] }, o);
  ok('damaged file refused', await message(/damaged/));
  await cdp('DOM.setFileInputFiles', { nodeId, files: [path.join(c.dl, file)] }, o);
  ok('asks before replacing', await until(() => evalIn(o, `!$('confirm').hidden && /\\(7 days\\)/.test($('confirm-text').textContent)`)));
  await evalIn(o, `$('confirm-yes').click()`);
  ok('backup restored', await message(/^Backup restored/));
  const norm = (s) => { const d = JSON.parse(s); return JSON.stringify([Object.entries(d.days).sort(), d.archive, d.settings]); };
  const after = await inSw('chrome.storage.local.get(["days","archive","settings"]).then(JSON.stringify)');
  ok('restored data is the same', norm(after) === norm(before));

  // A limit reached on a real page shows a real notification.
  await inSw(`serialize(async () => { const k = dayKey(Date.now()); const days = await getDays(); days[k] = { 'three.localhost': 3599000 }; await chrome.storage.local.set({ days, settings: { idleSeconds: 60, limits: { 'three.localhost': 60 } } }); })`);
  await c.open(at('three'));
  await sleep(1500);
  await inSw('onEvent()');
  ok('limit notification', await until(() => inSw(`chrome.notifications.getAll().then(n => 'limit-three.localhost' in n)`)));
  ok('no errors logged', c.logs.length === 0, c.logs);
} finally {
  c.kill();
  server.close();
}
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
