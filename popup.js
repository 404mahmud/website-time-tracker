// Website Time Tracker - popup.

const RANGE_LABELS = { today: 'today', week: 'the last 7 days', all: 'all time' };
const TOP_N = 10;

let state = { days: {}, current: null, offset: 0 }; // offset = popup clock vs worker clock
let range = 'today';
let renderedOrder = '';

const $ = (id) => document.getElementById(id);

// ---------- helpers ----------

function dayKey(date) {
  const d = new Date(date);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

function rangeKeys(r, days, now) {
  if (r === 'all') return Object.keys(days);
  const count = r === 'week' ? 7 : 1;
  const d = new Date(now);
  const keys = [];
  for (let i = 0; i < count; i++) {
    keys.push(dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - i)));
  }
  return keys;
}

function formatTime(ms) {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}

function faviconUrl(domain) {
  const url = new URL(chrome.runtime.getURL('/_favicon/'));
  url.searchParams.set('pageUrl', `https://${domain}`);
  url.searchParams.set('size', '32');
  return url.toString();
}

function send(msg) {
  return chrome.runtime.sendMessage(msg);
}

// ---------- data ----------

async function load() {
  const res = await send({ type: 'getData' });
  if (!res || res.error) throw new Error(res?.error || 'No response from background');
  state = { days: res.days, current: res.current, offset: res.now - Date.now() };
}

// Totals for the selected range, including the not-yet-saved live segment.
function computeTotals() {
  const now = Date.now() + state.offset;
  const totals = {};
  for (const key of rangeKeys(range, state.days, now)) {
    for (const [domain, ms] of Object.entries(state.days[key] || {})) {
      totals[domain] = (totals[domain] || 0) + ms;
    }
  }
  const cur = state.current;
  if (cur) {
    // Live time belongs to today, which is part of every range.
    const live = Math.max(0, now - cur.start);
    totals[cur.domain] = (totals[cur.domain] || 0) + live;
  }
  const sorted = Object.entries(totals)
    .filter(([, ms]) => ms >= 1000)
    .sort((a, b) => b[1] - a[1]);
  const sum = sorted.reduce((acc, [, ms]) => acc + ms, 0);
  return { top: sorted.slice(0, TOP_N), sum };
}

// ---------- rendering ----------

function buildRow(domain, index) {
  const li = document.createElement('li');
  li.className = 'row';
  li.dataset.domain = domain;

  const rank = document.createElement('span');
  rank.className = 'rank';
  rank.textContent = index + 1;

  const icon = document.createElement('img');
  icon.className = 'icon';
  icon.alt = '';
  icon.addEventListener('error', () => (icon.style.visibility = 'hidden'));
  icon.src = faviconUrl(domain);

  const site = document.createElement('div');
  site.className = 'site';
  const name = document.createElement('div');
  name.className = 'domain';
  name.title = domain;
  if (state.current?.domain === domain) {
    const dot = document.createElement('span');
    dot.className = 'live';
    dot.title = 'Counting now';
    name.append(dot);
  }
  name.append(domain);
  const track = document.createElement('div');
  track.className = 'track';
  const bar = document.createElement('div');
  bar.className = 'bar';
  track.append(bar);
  site.append(name, track);

  const time = document.createElement('span');
  time.className = 'time';

  const remove = document.createElement('button');
  remove.className = 'remove';
  remove.textContent = '✕';
  remove.title = `Clear ${domain} for ${RANGE_LABELS[range]}`;
  remove.addEventListener('click', () =>
    confirmThen(`Clear ${domain} for ${RANGE_LABELS[range]}?`, { scope: 'site', domain, range })
  );

  li.append(rank, icon, site, time, remove);
  return li;
}

function render() {
  const { top, sum } = computeTotals();
  $('total').textContent = formatTime(sum);
  $('empty').hidden = top.length > 0;

  const list = $('list');
  const order = range + '|' + (state.current?.domain || '') + '|' + top.map(([d]) => d).join(',');
  if (order !== renderedOrder) {
    list.replaceChildren(...top.map(([domain], i) => buildRow(domain, i)));
    renderedOrder = order;
  }

  // Update times and bars in place so hover/focus aren't lost every second.
  const max = top[0]?.[1] || 1;
  top.forEach(([, ms], i) => {
    const row = list.children[i];
    row.querySelector('.time').textContent = formatTime(ms);
    row.querySelector('.bar').style.width = `${Math.max(2, (ms / max) * 100)}%`;
  });
}

// ---------- reset ----------

let pendingReset = null;

function confirmThen(text, resetMsg) {
  pendingReset = resetMsg;
  $('confirm-text').textContent = text;
  $('confirm').hidden = false;
  $('confirm-no').focus();
}

function closeConfirm() {
  pendingReset = null;
  $('confirm').hidden = true;
}

$('confirm-no').addEventListener('click', closeConfirm);
$('confirm-yes').addEventListener('click', async () => {
  const msg = pendingReset;
  closeConfirm();
  if (!msg) return;
  await send({ type: 'reset', ...msg });
  await load();
  renderedOrder = '';
  render();
});

$('reset-today').addEventListener('click', () =>
  confirmThen("Clear all of today's time?", { scope: 'today' })
);
$('reset-all').addEventListener('click', () =>
  confirmThen('Clear ALL history? This cannot be undone.', { scope: 'all' })
);

// ---------- range tabs ----------

document.querySelectorAll('.ranges button').forEach((btn) => {
  btn.addEventListener('click', () => {
    range = btn.dataset.range;
    document.querySelectorAll('.ranges button').forEach((b) => b.classList.toggle('active', b === btn));
    closeConfirm();
    render();
  });
});

// ---------- start ----------

(async () => {
  try {
    await load();
  } catch (err) {
    console.error(err);
  }
  render();
  setInterval(render, 1000);
})();
