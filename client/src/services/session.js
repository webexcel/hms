// Session state shared by every tab of this browser (localStorage):
//   • last activity time — the idle logout counts from the latest action in ANY tab
//   • idle timeout       — from Settings → Security → Session Timeout (kept so it works before login)
//   • logout signal      — logging out in one tab logs out the others at once

const LAST_ACTIVITY = 'hms:lastActivity';
const IDLE_TIMEOUT = 'hms:idleTimeoutMs';
const LOGOUT_SIGNAL = 'hms:logout';

export const DEFAULT_SESSION_TIMEOUT = '1 hour';

// '30 minutes' | '1 hour' | '4 hours' | 'Never' → milliseconds (0 = never)
export function parseTimeout(value) {
  const s = String(value || DEFAULT_SESSION_TIMEOUT).trim().toLowerCase();
  if (!s || s === 'never' || s === 'off') return 0;
  const m = s.match(/^(\d+(?:\.\d+)?)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours)?$/);
  if (!m) return parseTimeout(DEFAULT_SESSION_TIMEOUT);
  const n = parseFloat(m[1]);
  const unit = m[2] || 'minutes';
  return Math.round(n * (unit.startsWith('h') ? 3600000 : 60000));
}

const read = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, String(v)); } catch { /* private mode */ } };

export function getLastActivity() {
  return parseInt(read(LAST_ACTIVITY), 10) || 0;
}

export function markActivity(at = Date.now()) {
  write(LAST_ACTIVITY, at);
}

export function getIdleTimeout() {
  const v = read(IDLE_TIMEOUT);
  return v == null ? parseTimeout(DEFAULT_SESSION_TIMEOUT) : (parseInt(v, 10) || 0);
}

export function setIdleTimeout(ms) {
  write(IDLE_TIMEOUT, ms);
}

// True when this browser has been idle longer than the timeout (e.g. PC left overnight)
export function isIdleExpired() {
  const timeout = getIdleTimeout();
  const last = getLastActivity();
  return timeout > 0 && last > 0 && Date.now() - last >= timeout;
}

export function broadcastLogout(reason = 'logout') {
  write(LOGOUT_SIGNAL, JSON.stringify({ at: Date.now(), reason }));
}

// Calls fn(reason) when another tab logs out. Returns an unsubscribe function.
export function onLogoutElsewhere(fn) {
  const handler = (e) => {
    if (e.key !== LOGOUT_SIGNAL || !e.newValue) return;
    let reason = 'logout';
    try { reason = JSON.parse(e.newValue).reason || 'logout'; } catch { /* ignore */ }
    fn(reason);
  };
  window.addEventListener('storage', handler);
  return () => window.removeEventListener('storage', handler);
}
