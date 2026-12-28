// Website Time Tracker - settings page.

const $ = (id) => document.getElementById(id);

async function send(msg) {
  const res = await chrome.runtime.sendMessage(msg);
  if (!res || res.error) throw new Error(res?.error || 'The extension did not respond. Reload this page.');
  return res;
}

function show(text, isError = false) {
  $('message').textContent = text;
  $('message').classList.toggle('error', isError);
  $('message').hidden = false;
}

// Run an action, then show the result or what went wrong.
async function attempt(action, done) {
  try {
    await action();
    await load();
    show(done);
  } catch (err) {
    show(err.message, true);
  }
}

async function load() {
  const { days, archive, settings } = await send({ type: 'getData' });
  $('idle').value = settings.idleSeconds;

  const limits = Object.entries(settings.limits).sort(([a], [b]) => a.localeCompare(b));
  $('limits').replaceChildren(...limits.map(buildLimit));
  $('no-limits').hidden = limits.length > 0;

  // Suggest websites that already have time recorded.
  const seen = new Set([...Object.values(days), archive].flatMap(Object.keys));
  $('sites').replaceChildren(...[...seen].sort().map((domain) => new Option(domain, domain)));
}

function buildLimit([domain, minutes]) {
  const li = document.createElement('li');
  const site = document.createElement('span');
  site.className = 'site';
  site.textContent = domain;
  const time = document.createElement('span');
  time.textContent = `${formatMinutes(minutes)} a day`;
  const remove = document.createElement('button');
  remove.textContent = 'Remove';
  remove.ariaLabel = `Remove the limit for ${domain}`;
  remove.addEventListener('click', () =>
    attempt(() => send({ type: 'setLimit', domain, minutes: null }), `Limit for ${domain} removed.`)
  );
  li.append(site, time, remove);
  return li;
}

$('limit-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const domain = parseSite($('limit-site').value);
  if (!domain) return show('Enter a website such as youtube.com.', true);
  const minutes = Number($('limit-hours').value) * 60 + Number($('limit-minutes').value);
  attempt(async () => {
    await send({ type: 'setLimit', domain, minutes });
    $('limit-site').value = '';
  }, `Limit for ${domain} saved: ${formatMinutes(minutes)} a day.`);
});

$('idle').addEventListener('change', () =>
  attempt(() => send({ type: 'setIdle', seconds: Number($('idle').value) }), 'Pause time saved.')
);

// ---------- backup ----------

$('export').addEventListener('click', () =>
  attempt(async () => {
    const data = await send({ type: 'exportData' });
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `website-time-tracker-${dayKey(Date.now())}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }, 'Backup saved to your downloads.')
);

let pendingImport = null;

function closeConfirm() {
  pendingImport = null;
  $('confirm').hidden = true;
}

$('import').addEventListener('click', () => $('file').click());

$('file').addEventListener('change', async () => {
  const [file] = $('file').files;
  if (!file) return;
  closeConfirm();
  $('message').hidden = true;
  try {
    let data;
    try {
      data = JSON.parse(await file.text());
    } catch {
      throw new Error("This backup can't be used: the file is damaged or not a backup.");
    }
    const count = Object.keys(readBackup(data).days).length;
    pendingImport = data;
    $('confirm-text').textContent =
      `Replace your current history and settings with ${file.name} (${count} ${count === 1 ? 'day' : 'days'})? This can't be undone.`;
    $('confirm').hidden = false;
    $('confirm-no').focus();
  } catch (err) {
    show(err.message, true);
  }
  $('file').value = ''; // so the same file can be chosen again
});

$('confirm-no').addEventListener('click', closeConfirm);
$('confirm-yes').addEventListener('click', () => {
  const data = pendingImport;
  closeConfirm();
  if (data) attempt(() => send({ type: 'importData', data }), 'Backup restored.');
});

// ---------- start ----------

$('version').textContent = chrome.runtime.getManifest().version;
load().catch((err) => show(err.message, true));
