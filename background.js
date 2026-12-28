// Website Time Tracker - background service worker.
//
// Time is counted for the active tab of the focused Chrome window only.
// The open segment ({ domain, start }) lives in chrome.storage.session so it
// survives the service worker being shut down.
//
// chrome.storage.local holds:
//   days      { 'YYYY-MM-DD': { domain: ms } }  the last 90 days
//   archive   { domain: ms }                    totals from before that
//   settings  { idleSeconds, limits }
//   notified  { date, domains: { domain: limit already notified for } }

importScripts('shared.js');

const FLUSH_MINUTES = 1;            // save the open segment this often
const MAX_SEGMENT_MS = 3 * 60_000;  // longer gaps (e.g. computer slept) are dropped
const KEEP_DAYS = 90;               // older days are folded into the archive

// Run state-changing work one at a time so overlapping events can't
// double-count or lose time.
let queue = Promise.resolve();
function serialize(fn) {
  const run = queue.then(fn);
  queue = run.catch(() => {}); // one failure must not block later work
  return run;
}

const logError = (err) => console.error('[time-tracker]', err);

// ---------- storage ----------

async function getDays() {
  const { days = {} } = await chrome.storage.local.get('days');
  return days;
}

async function getArchive() {
  const { archive = {} } = await chrome.storage.local.get('archive');
  return archive;
}

async function getSettings() {
  const { settings = {} } = await chrome.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...settings };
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
  return days;
}

// Fold days older than KEEP_DAYS into the all-time totals.
async function archiveOldDays() {
  const days = await getDays();
  const cutoff = dayKey(Date.now() - KEEP_DAYS * DAY_MS);
  const old = Object.keys(days).filter((key) => key < cutoff);
  if (!old.length) return;
  const archive = await getArchive();
  for (const key of old) {
    for (const [domain, ms] of Object.entries(days[key])) {
      archive[domain] = (archive[domain] || 0) + ms;
    }
    delete days[key];
  }
  await chrome.storage.local.set({ days, archive }); // one write, so nothing is counted twice
}

// ---------- tracking ----------

// The toolbar popup can take the focus from its window. The website behind it
// is still the one being used, so an open popup counts as focus.
async function isPopupOpen() {
  const popups = await chrome.runtime.getContexts({ contextTypes: ['POPUP'] });
  return popups.length > 0;
}

// Which domain should be counted right now? null = nothing.
async function computeTarget() {
  const win = await chrome.windows.getLastFocused().catch(() => null);
  if (!win || !(win.focused || (await isPopupOpen()))) return null;

  const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
  if (!tab || !tab.url) return null;

  const domain = toDomain(tab.url);
  if (!domain) return null;

  const idle = await chrome.idle.queryState((await getSettings()).idleSeconds);
  if (idle === 'locked') return null;
  if (idle === 'idle' && !tab.audible) return null; // keep counting videos/music

  return domain;
}

async function startSegment(now) {
  const domain = await computeTarget();
  await setCurrent(domain ? { domain, start: now } : null);
}

// Save the open segment up to `now`.
async function commit(now) {
  const cur = await getCurrent();
  if (!cur) return;
  const elapsed = now - cur.start;
  if (elapsed > 0 && elapsed <= MAX_SEGMENT_MS) {
    const days = await addTime(cur.domain, cur.start, now);
    await checkLimit(cur.domain, days, now);
  }
}

// Save what has been counted so far and start a fresh segment.
async function refresh() {
  const now = Date.now();
  await commit(now);
  await startSegment(now);
}

const onEvent = () => serialize(refresh).catch(logError);

// ---------- daily limits ----------

// Notify once per day and limit. Changing the limit allows a new notification.
async function checkLimit(domain, days, now) {
  const limit = (await getSettings()).limits[domain];
  if (!limit) return;
  const today = dayKey(now);
  const spent = days[today]?.[domain] || 0;
  if (spent < limit * 60_000) return;

  let { notified } = await chrome.storage.local.get('notified');
  if (notified?.date !== today) notified = { date: today, domains: {} };
  if (notified.domains[domain] === limit) return;
  notified.domains[domain] = limit;
  await chrome.storage.local.set({ notified });

  // A failed notification must not stop the timer.
  await chrome.notifications.create(`limit-${domain}`, {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icons/icon128.png'),
    title: `Daily limit reached: ${domain}`,
    message: `You have spent ${formatTime(spent)} there today. Your limit is ${formatMinutes(limit)}.`,
  }).catch((err) => console.warn('[time-tracker] notification failed:', err));
}

// After a reset, let the limit notify again.
async function forgetNotified(domain) {
  const { notified } = await chrome.storage.local.get('notified');
  if (!notified) return;
  if (domain) delete notified.domains[domain];
  else notified.domains = {};
  await chrome.storage.local.set({ notified });
}

// ---------- events ----------

chrome.tabs.onActivated.addListener(onEvent);
chrome.tabs.onRemoved.addListener(onEvent);
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (tab.active && (changeInfo.url || 'audible' in changeInfo)) onEvent();
});
chrome.windows.onFocusChanged.addListener(onEvent);
chrome.idle.onStateChanged.addListener(onEvent);

// The popup stays connected while it is open, so we notice when it closes.
chrome.runtime.onConnect.addListener((port) => port.onDisconnect.addListener(onEvent));

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== 'flush') return;
  serialize(async () => {
    await refresh();
    await archiveOldDays();
  }).catch(logError);
});

async function ensureAlarm() {
  const alarm = await chrome.alarms.get('flush');
  if (!alarm) await chrome.alarms.create('flush', { periodInMinutes: FLUSH_MINUTES });
}

async function applyIdleSetting() {
  chrome.idle.setDetectionInterval((await getSettings()).idleSeconds);
}

async function startUp() {
  await serialize(async () => {
    await archiveOldDays();
    await startSegment(Date.now()); // anything left over is stale
  }).catch(logError);
}
chrome.runtime.onStartup.addListener(startUp);
chrome.runtime.onInstalled.addListener(startUp);
ensureAlarm();
applyIdleSetting();

// ---------- messages from the popup and the settings page ----------

const handlers = {
  async getData() {
    await refresh();
    return {
      days: await getDays(),
      archive: await getArchive(),
      settings: await getSettings(),
      current: await getCurrent(),
      now: Date.now(),
    };
  },

  async reset({ scope, domain, range }) {
    const now = Date.now();
    await commit(now);
    let days = await getDays();
    let archive = await getArchive();

    if (scope === 'all') {
      days = {};
      archive = {};
      await forgetNotified();
    } else if (scope === 'today') {
      delete days[dayKey(now)];
      await forgetNotified();
    } else if (scope === 'site' && domain) {
      for (const key of rangeKeys(range, days, now)) {
        if (!days[key]) continue;
        delete days[key][domain];
        if (Object.keys(days[key]).length === 0) delete days[key];
      }
      if (range === 'all') delete archive[domain];
      await forgetNotified(domain);
    }

    await chrome.storage.local.set({ days, archive });
    await startSegment(now); // restart the timer for the current site from 0
  },

  async setIdle({ seconds }) {
    if (!IDLE_CHOICES.includes(seconds)) throw new Error('Unknown idle time.');
    await chrome.storage.local.set({ settings: { ...(await getSettings()), idleSeconds: seconds } });
    await applyIdleSetting();
  },

  // minutes = null removes the limit
  async setLimit({ domain, minutes }) {
    const settings = await getSettings();
    const limits = { ...settings.limits };
    if (minutes === null) delete limits[domain];
    else if (domain && isLimit(minutes)) limits[domain] = minutes;
    else throw new Error('Enter a limit between 1 minute and 24 hours.');
    await chrome.storage.local.set({ settings: { ...settings, limits } });
  },

  async exportData() {
    await refresh();
    return {
      app: BACKUP_APP,
      format: 1,
      exportedAt: new Date(Date.now()).toISOString(),
      days: await getDays(),
      archive: await getArchive(),
      settings: await getSettings(),
    };
  },

  // Replaces everything, so restoring the same file twice can't double the time.
  async importData({ data }) {
    const clean = readBackup(data);
    await chrome.storage.local.set(clean);
    await forgetNotified();
    await archiveOldDays();
    await applyIdleSetting();
    await startSegment(Date.now());
  },
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const handler = Object.hasOwn(handlers, msg.type) ? handlers[msg.type] : null;
  if (!handler) {
    sendResponse({ error: `Unknown message: ${msg.type}` });
    return false;
  }
  serialize(() => handler(msg)).then(
    (result) => sendResponse(result ?? { ok: true }),
    (err) => sendResponse({ error: err.message })
  );
  return true; // respond asynchronously
});
