// Helpers used by the service worker, the popup and the settings page.

const DEFAULT_SETTINGS = { idleSeconds: 60, limits: {} }; // limits: { domain: minutes per day }
const IDLE_CHOICES = [60, 120, 300, 600];
const BACKUP_APP = 'website-time-tracker';
const DAY_MS = 86_400_000;

function dayKey(date) {
  const d = new Date(date);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

// Day keys in a range, newest first.
function rangeKeys(range, days, now = Date.now()) {
  if (range === 'all') return Object.keys(days);
  const count = range === 'week' ? 7 : 1;
  const d = new Date(now);
  const keys = [];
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

// Accepts what people type: "youtube.com", "www.youtube.com" or a full address.
function parseSite(text) {
  const t = text.trim();
  if (!t || /\s/.test(t)) return null;
  const domain = toDomain(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`);
  return domain && (domain.includes('.') || domain === 'localhost') ? domain : null;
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

function formatMinutes(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return [h && `${h}h`, m && `${m}m`].filter(Boolean).join(' ') || '0m';
}

function isLimit(minutes) {
  return Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440;
}

// Checks a backup file's contents and returns a clean copy, or throws.
function readBackup(data) {
  const bad = (why) => new Error(`This backup can't be used: ${why}.`);
  const isObj = (o) => o !== null && typeof o === 'object' && !Array.isArray(o);
  if (!isObj(data) || data.app !== BACKUP_APP) throw bad('it was not made by Website Time Tracker');
  if (data.format !== 1) throw bad('it was made by a newer version');

  const readTimes = (src, max) => {
    if (!isObj(src)) throw bad('some times are missing');
    const out = {};
    for (const [domain, ms] of Object.entries(src)) {
      if (domain === '__proto__' || !domain || /[\s/]/.test(domain)) throw bad('it has an invalid website name');
      if (!Number.isFinite(ms) || ms < 0 || ms > max) throw bad(`the time for ${domain} is invalid`);
      out[domain] = ms;
    }
    return out;
  };

  if (!isObj(data.days)) throw bad('the history is missing');
  const days = {};
  for (const [key, sites] of Object.entries(data.days)) {
    const [y, m, d] = key.split('-').map(Number);
    if (!/^\d{4}-\d\d-\d\d$/.test(key) || dayKey(new Date(y, m - 1, d)) !== key) throw bad('it has an invalid date');
    days[key] = readTimes(sites, 25 * 3_600_000); // the autumn clock change makes a 25-hour day
  }
  const archive = readTimes(data.archive ?? {}, Number.MAX_SAFE_INTEGER);

  const settings = { idleSeconds: DEFAULT_SETTINGS.idleSeconds, limits: {} };
  if (IDLE_CHOICES.includes(data.settings?.idleSeconds)) settings.idleSeconds = data.settings.idleSeconds;
  for (const [site, minutes] of Object.entries(data.settings?.limits ?? {})) {
    const domain = parseSite(site);
    if (!domain || !isLimit(minutes)) throw bad('it has an invalid daily limit');
    settings.limits[domain] = minutes;
  }
  return { days, archive, settings };
}
