// Timer logic against a simulated Chrome with a clock we control.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const EXT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let fails = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
}

let now = new Date(2026, 11, 15, 10, 0, 0).getTime();
class FakeDate extends Date {
  constructor(...a) { super(...(a.length ? a : [now])); }
  static now() { return now; }
}
const env = { focused: true, popup: false, idle: 'active', tab: { url: 'https://www.youtube.com/watch', active: true }, detection: 0, asked: 0, notes: [], failNotes: false };
const evt = () => { const ls = []; return { addListener: (f) => ls.push(f), fire: (...a) => Promise.all(ls.map((f) => f(...a))) }; };
const area = () => { const d = {}; return { d,
  get: async (k) => (k in d ? { [k]: structuredClone(d[k]) } : {}),
  set: async (o) => { for (const [k, v] of Object.entries(o)) d[k] = structuredClone(v); } }; };
const alarms = {};
const chrome = {
  storage: { local: area(), session: area() },
  windows: { getLastFocused: async () => ({ id: 1, focused: env.focused }), onFocusChanged: evt() },
  tabs: { query: async () => [env.tab], onActivated: evt(), onRemoved: evt(), onUpdated: evt() },
  idle: { setDetectionInterval: (s) => { env.detection = s; }, queryState: async (s) => { env.asked = s; return env.idle; }, onStateChanged: evt() },
  alarms: { get: async (n) => alarms[n], create: async (n, o) => { alarms[n] = o; }, onAlarm: evt() },
  notifications: { create: async (id, o) => { if (env.failNotes) throw new Error('blocked'); env.notes.push(o); } },
  runtime: { onStartup: evt(), onInstalled: evt(), onMessage: evt(), onConnect: evt(), getURL: (p) => p, getContexts: async () => (env.popup ? [{}] : []) },
};
const ctx = vm.createContext({ chrome, Date: FakeDate, URL, console: { error: console.error, warn() {} } });
const load = (f) => vm.runInContext(fs.readFileSync(path.join(EXT, f), 'utf8'), ctx, { filename: f });
ctx.importScripts = load;
load('background.js');

const store = chrome.storage.local.d;
const drain = () => vm.runInContext('serialize(async () => {})', ctx);
const adv = (s) => { now += s * 1000; };
const fire = async (e, ...a) => { await e.fire(...a); await drain(); };
const tick = () => fire(chrome.alarms.onAlarm, { name: 'flush' });
const visit = (url, extra) => { env.tab = { url, active: true, ...extra }; return fire(chrome.tabs.onActivated, {}); };
const cur = () => chrome.storage.session.d.current;
const spent = (domain, day = '2026-12-15') => store.days?.[day]?.[domain];
const msg = (m) => new Promise((res) => chrome.runtime.onMessage.fire(m, {}, (r) => res(JSON.parse(JSON.stringify(r)))));

// --- timer ---
await fire(chrome.runtime.onInstalled);
eq('alarm created', alarms.flush, { periodInMinutes: 1 });
eq('starts on youtube, without www', cur()?.domain, 'youtube.com');
adv(50); await visit('https://github.com/x');
eq('youtube 50s', spent('youtube.com'), 50000);
adv(30); env.focused = false; await fire(chrome.windows.onFocusChanged, -1);
eq('github 30s', spent('github.com'), 30000);
eq('paused when Chrome loses focus', cur(), null);
adv(100); env.popup = true; await msg({ type: 'getData' });
eq('counts while the popup is open', cur()?.domain, 'github.com');
eq('time without focus not counted', spent('github.com'), 30000);
env.popup = false; adv(10);
let close; await fire(chrome.runtime.onConnect, { onDisconnect: { addListener: (f) => { close = f; } } });
await close(); await drain();
eq('pauses when the popup closes on an unfocused window', [cur(), spent('github.com')], [null, 40000]);
env.focused = true; await fire(chrome.windows.onFocusChanged, 1);
adv(60); env.idle = 'idle'; await fire(chrome.idle.onStateChanged, 'idle');
eq('paused when idle', [cur(), spent('github.com')], [null, 100000]);
env.tab = { url: 'https://youtube.com/v', active: true, audible: true };
await fire(chrome.tabs.onUpdated, 5, { audible: true }, env.tab);
eq('sound counts while idle', cur()?.domain, 'youtube.com');
env.idle = 'locked'; await fire(chrome.idle.onStateChanged, 'locked');
eq('paused when locked, even with sound', cur(), null);
env.idle = 'active'; await visit('https://youtube.com/v');
adv(600); await tick();
eq('10-minute sleep dropped', spent('youtube.com'), 50000);
await visit('chrome://extensions');
eq('chrome:// ignored', cur(), null);

now = new Date(2026, 11, 15, 23, 59, 30).getTime();
await visit('https://news.site.com');
adv(60); await tick();
eq('split at midnight', [spent('news.site.com'), spent('news.site.com', '2026-12-16')], [30000, 30000]);

// --- idle setting ---
eq('default idle time', [env.detection, env.asked], [60, 60]);
await msg({ type: 'setIdle', seconds: 300 }); await tick();
eq('idle time changed', [env.detection, env.asked, store.settings.idleSeconds], [300, 300, 300]);
eq('unknown idle time refused', !!(await msg({ type: 'setIdle', seconds: 7 })).error, true);

// --- limits ---
await visit('https://www.limited.com');
await msg({ type: 'setLimit', domain: 'limited.com', minutes: 2 });
adv(60); await tick();
eq('no notification below the limit', env.notes.length, 0);
adv(60); await tick();
eq('notified at the limit', env.notes.map((n) => [n.title, n.message]), [['Daily limit reached: limited.com', 'You have spent 2m 00s there today. Your limit is 2m.']]);
adv(60); await tick();
eq('notified once', env.notes.length, 1);
await msg({ type: 'setLimit', domain: 'limited.com', minutes: 4 });
adv(60); await tick();
eq('raised limit notifies again', env.notes.length, 2);
await msg({ type: 'reset', scope: 'today' });
eq('reset today clears today only', [store.days['2026-12-16'], spent('github.com')], [undefined, 100000]);
eq('timer restarts at 0', cur(), { domain: 'limited.com', start: now });
env.failNotes = true;
for (let i = 0; i < 4; i++) { adv(60); await tick(); }
eq('a blocked notification does not stop the timer', [spent('limited.com', '2026-12-16'), cur()?.domain], [240000, 'limited.com']);
env.failNotes = false;
now = new Date(2026, 11, 17, 9, 0, 0).getTime(); await tick();
for (let i = 0; i < 4; i++) { adv(60); await tick(); }
eq('notifies again the next day', env.notes.length, 3);
eq('limit of 0 refused', !!(await msg({ type: 'setLimit', domain: 'a.com', minutes: 0 })).error, true);
await msg({ type: 'setLimit', domain: 'limited.com', minutes: null });
eq('limit removed', store.settings, { idleSeconds: 300, limits: {} });

// --- archive ---
await visit('chrome://newtab');
store.days = { '2026-01-01': { 'old.com': 5, 'a.com': 1 }, '2026-01-02': { 'old.com': 7 }, '2026-12-17': { 'a.com': 2 } };
store.archive = { 'old.com': 100 };
await tick(); await tick();
eq('old days move to the archive once', [Object.keys(store.days), store.archive], [['2026-12-17'], { 'old.com': 112, 'a.com': 1 }]);

// --- backup ---
const backup = await msg({ type: 'exportData' });
await msg({ type: 'reset', scope: 'all' });
eq('reset everything', [store.days, store.archive], [{}, {}]);
eq('restore', [await msg({ type: 'importData', data: backup }), await msg({ type: 'importData', data: backup })], [{ ok: true }, { ok: true }]);
eq('restoring twice does not double', [store.days, store.archive, store.settings], [backup.days, backup.archive, backup.settings]);
const bad = {
  'another file': { hello: 1 }, 'an array': [], 'null': null,
  'a newer format': { ...backup, format: 2 },
  'a bad date': { ...backup, days: { '2026-02-31': {} } },
  'negative time': { ...backup, days: { '2026-12-01': { 'a.com': -1 } } },
  'text as time': { ...backup, archive: { 'a.com': '5' } },
  'too much time in a day': { ...backup, days: { '2026-12-01': { 'a.com': 1e9 } } },
  'a bad limit': { ...backup, settings: { limits: { 'a.com': 99999 } } },
};
for (const [name, data] of Object.entries(bad)) eq(`refuses ${name}`, !!(await msg({ type: 'importData', data })).error, true);
eq('refused backups change nothing', [store.days, store.archive], [backup.days, backup.archive]);

// --- reset one site ---
store.days['2026-12-16'] = { 'a.com': 9 };
await msg({ type: 'reset', scope: 'site', domain: 'a.com', range: 'week' });
eq('site reset for a week keeps older time', [store.days, store.archive['a.com']], [{}, 1]);
await msg({ type: 'reset', scope: 'site', domain: 'a.com', range: 'all' });
eq('site reset for all time', store.archive, { 'old.com': 112 });

// --- helpers ---
eq('parseSite', ['youtube.com', ' WWW.YouTube.com ', 'https://www.youtube.com/watch?v=1', 'youtube.com:80/x', 'not a site', 'youtube', '', 'ftp://a.com'].map(ctx.parseSite),
  ['youtube.com', 'youtube.com', 'youtube.com', 'youtube.com', null, null, null, null]);
eq('formatMinutes', [30, 60, 90].map(ctx.formatMinutes), ['30m', '1h', '1h 30m']);
eq('unknown message', !!(await msg({ type: 'toString' })).error, true);

console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
