// Website Time Tracker - popup.

const RANGE_LABELS = { today: 'today', week: 'the last 7 days', all: 'all time' };
const TOP_N = 10;

let state = { days: {}, archive: {}, settings: DEFAULT_SETTINGS, current: null, offset: 0 }; // offset = popup clock vs worker clock
let range = 'today';
let renderedOrder = '';
let renderedDays = '';

const $ = (id) => document.getElementById(id);

// ---------- helpers ----------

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
  state = { ...res, offset: res.now - Date.now() };
}

// Totals for the selected range, including the not-yet-saved live segment.
function computeTotals() {
  const now = Date.now() + state.offset;
  const totals = range === 'all' ? { ...state.archive } : {};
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
  const label = document.createElement('span');
  label.className = 'label';
  label.textContent = domain;
  const limit = document.createElement('span');
  limit.className = 'limit';
  name.append(label, limit);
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
  remove.ariaLabel = remove.title = `Clear ${domain} for ${RANGE_LABELS[range]}`;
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

  renderChart();

  // Update times and bars in place so hover/focus aren't lost every second.
  const max = top[0]?.[1] || 1;
  top.forEach(([domain, ms], i) => {
    const row = list.children[i];
    const limit = range === 'today' ? state.settings.limits[domain] : 0; // limits are per day
    const over = !!limit && ms >= limit * 60_000;
    row.classList.toggle('over', over);
    row.querySelector('.limit').textContent = limit ? `${over ? 'over ' : ''}${formatMinutes(limit)} limit` : '';
    row.querySelector('.time').textContent = formatTime(ms);
    row.querySelector('.bar').style.width = `${Math.max(2, (ms / max) * 100)}%`;
  });
}

// One bar per day for the last 7 days, oldest on the left.
function renderChart() {
  $('chart-box').hidden = range !== 'week';
  if (range !== 'week') return;

  const now = Date.now() + state.offset;
  const keys = rangeKeys('week', state.days, now).reverse();
  const totals = keys.map((key) => Object.values(state.days[key] || {}).reduce((a, b) => a + b, 0));
  if (state.current) totals[6] += Math.max(0, now - state.current.start);

  const chart = $('chart');
  if (renderedDays !== keys.join()) {
    chart.replaceChildren(...keys.map(buildDay));
    renderedDays = keys.join();
  }
  const max = Math.max(...totals);
  const peak = totals.indexOf(max);
  totals.forEach((ms, i) => {
    const day = chart.children[i];
    day.dataset.time = formatTime(ms);
    day.ariaLabel = `${day.dataset.date}: ${formatTime(ms)}`;
    // 46px leaves room for the label on the highest bar.
    day.querySelector('.column').style.height = ms >= 1000 ? `${Math.max(2, (ms / max) * 46)}px` : '0';
    day.querySelector('.peak').textContent = i === peak && ms >= 1000 ? formatTime(ms) : '';
  });
  if (tipDay) showTip(tipDay);
}

function buildDay(key, i) {
  const [y, m, d] = key.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const li = document.createElement('li');
  li.className = i === 6 ? 'day today' : 'day';
  li.tabIndex = 0;
  li.dataset.date = date.toLocaleDateString('en', { weekday: 'long', day: 'numeric', month: 'short' });
  const plot = document.createElement('div');
  plot.className = 'plot';
  const peak = document.createElement('span');
  peak.className = 'peak';
  const column = document.createElement('div');
  column.className = 'column';
  plot.append(peak, column);
  const weekday = document.createElement('div');
  weekday.className = 'weekday';
  weekday.textContent = i === 6 ? 'Today' : date.toLocaleDateString('en', { weekday: 'short' });
  li.append(plot, weekday);
  for (const e of ['mouseenter', 'focus']) li.addEventListener(e, () => showTip(li));
  for (const e of ['mouseleave', 'blur']) li.addEventListener(e, hideTip);
  return li;
}

let tipDay = null;

function showTip(day) {
  tipDay = day;
  const tip = $('tip');
  tip.textContent = `${day.dataset.date}: ${day.dataset.time}`;
  tip.hidden = false;
  const half = tip.offsetWidth / 2;
  const mid = day.offsetLeft + day.offsetWidth / 2;
  tip.style.left = `${Math.min(Math.max(mid, half), $('chart').offsetWidth - half)}px`;
}

function hideTip() {
  tipDay = null;
  $('tip').hidden = true;
}

// ---------- reset ----------

let pendingReset = null;

function confirmThen(text, resetMsg) {
  pendingReset = resetMsg;
  $('confirm-text').textContent = text;
  $('confirm').hidden = false;
  $('actions').hidden = true;
  $('confirm-no').focus();
}

function closeConfirm() {
  pendingReset = null;
  $('confirm').hidden = true;
  $('actions').hidden = false;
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
    document.querySelectorAll('.ranges button').forEach((b) => {
      b.classList.toggle('active', b === btn);
      b.ariaPressed = String(b === btn);
    });
    closeConfirm();
    render();
  });
});

// ---------- start ----------

$('open-settings').addEventListener('click', () => chrome.runtime.openOptionsPage());

chrome.runtime.connect({ name: 'popup' }); // tells the timer when the popup closes

(async () => {
  try {
    await load();
  } catch (err) {
    console.error(err);
  }
  render();
  setInterval(render, 1000);
})();
