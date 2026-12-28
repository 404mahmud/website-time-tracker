// Website Time Tracker - background service worker.
//
// Time is counted for the active tab of the focused Chrome window only.
// The open segment ({ domain, start }) lives in chrome.storage.session so it
// survives the service worker being shut down. Finished time is added to
// chrome.storage.local under days[YYYY-MM-DD][domain] in milliseconds.

const IDLE_SECONDS = 60;            // no input for this long = idle
const FLUSH_MINUTES = 1;            // save the open segment this often
const MAX_SEGMENT_MS = 3 * 60_000;  // longer gaps (e.g. computer slept) are dropped
const KEEP_DAYS = 90;               // history older than this is deleted

chrome.idle.setDetectionInterval(IDLE_SECONDS);

// ---------- helpers ----------

function dayKey(date) {
  const d = new Date(date);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

function rangeKeys(range, days, now = Date.now()) {
  if (range === 'all') return Object.keys(days);
  const count = range === 'week' ? 7 : 1;
  const keys = [];
  const d = new Date(now);
  for (let i = 0; i < count; i++) {
    keys.push(dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - i)));
  }
  return keys;
}

function toDomain(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.hostname.replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}

// Run state-changing work one at a time so overlapping events can't
// double-count or lose time.
let queue = Promise.resolve();
function serialize(fn) {
  const run = queue.then(fn);
  queue = run.catch((err) => console.error('[time-tracker]', err));
  return run;
}

// ---------- storage ----------

async function getDays() {
  const { days = {} } = await chrome.storage.local.get('days');
  return days;
}

async function getCurrent() {
  const { current = null } = await chrome.storage.session.get('current');
  return current;
}

function setCurrent(current) {
  return chrome.storage.session.set({ current });
}

// Add [start, end) to a domain, splitting across midnight if needed.
async function addTime(domain, start, end) {
  const days = await getDays();
  let s = start;
  while (s < end) {
    const d = new Date(s);
    const nextMidnight = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
    const segEnd = Math.min(end, nextMidnight);
    const key = dayKey(d);
    days[key] ??= {};
    days[key][domain] = (days[key][domain] || 0) + (segEnd - s);
    s = segEnd;
  }
  await chrome.storage.local.set({ days });
}

async function pruneOldDays() {
  const days = await getDays();
  const cutoff = dayKey(Date.now() - KEEP_DAYS * 86_400_000);
  let changed = false;
  for (const key of Object.keys(days)) {
    if (key < cutoff) {
      delete days[key];
      changed = true;
    }
  }
  if (changed) await chrome.storage.local.set({ days });
}

// ---------- tracking ----------

// Which domain should be counted right now? null = nothing.
async function computeTarget() {
  const win = await chrome.windows.getLastFocused().catch(() => null);
  if (!win || !win.focused) return null;

  const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
  if (!tab || !tab.url) return null;

  const domain = toDomain(tab.url);
  if (!domain) return null;

  const idle = await chrome.idle.queryState(IDLE_SECONDS);
  if (idle === 'locked') return null;
  if (idle === 'idle' && !tab.audible) return null; // keep counting videos/music

  return domain;
}

// Save the open segment up to `now`.
async function commit(now) {
  const cur = await getCurrent();
  if (!cur) return;
  const elapsed = now - cur.start;
  if (elapsed > 0 && elapsed <= MAX_SEGMENT_MS) {
    await addTime(cur.domain, cur.start, now);
  }
}

// Save what has been counted so far and start a fresh segment.
async function refresh() {
  const now = Date.now();
  await commit(now);
  const domain = await computeTarget();
  await setCurrent(domain ? { domain, start: now } : null);
}

const onEvent = () => serialize(refresh);

async function ensureAlarm() {
  const alarm = await chrome.alarms.get('flush');
  if (!alarm) chrome.alarms.create('flush', { periodInMinutes: FLUSH_MINUTES });
}

// ---------- events ----------

chrome.tabs.onActivated.addListener(onEvent);
chrome.tabs.onRemoved.addListener(onEvent);
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (tab.active && (changeInfo.url || 'audible' in changeInfo)) onEvent();
});
chrome.windows.onFocusChanged.addListener(onEvent);
chrome.idle.onStateChanged.addListener(onEvent);

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'flush') onEvent();
});

async function startUp() {
  await ensureAlarm();
  await pruneOldDays();
  await serialize(async () => {
    await setCurrent(null); // anything left over is stale
    await refresh();
  });
}
chrome.runtime.onStartup.addListener(startUp);
chrome.runtime.onInstalled.addListener(startUp);
ensureAlarm();

// ---------- messages from the popup ----------

async function handleMessage(msg) {
  switch (msg.type) {
    case 'getData':
      return serialize(async () => {
        await refresh();
        return { days: await getDays(), current: await getCurrent(), now: Date.now() };
      });

    case 'reset':
      return serialize(async () => {
        const now = Date.now();
        await commit(now);
        let days = await getDays();

        if (msg.scope === 'all') {
          days = {};
        } else if (msg.scope === 'today') {
          delete days[dayKey(now)];
        } else if (msg.scope === 'site' && msg.domain) {
          for (const key of rangeKeys(msg.range, days, now)) {
            if (days[key]) {
              delete days[key][msg.domain];
              if (Object.keys(days[key]).length === 0) delete days[key];
            }
          }
        }

        await chrome.storage.local.set({ days });
        // Restart the timer for the current site from 0.
        const domain = await computeTarget();
        await setCurrent(domain ? { domain, start: now } : null);
        return { ok: true };
      });

    default:
      return { error: `Unknown message: ${msg.type}` };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handleMessage(msg).then(sendResponse, (err) => sendResponse({ error: String(err) }));
  return true; // respond asynchronously
});
