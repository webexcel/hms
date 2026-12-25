import { useEffect, useRef, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import api from '../../services/api';
import {
  parseTimeout, getIdleTimeout, setIdleTimeout, getLastActivity, markActivity,
} from '../../services/session';

// Logs the user out after Settings → Security → Session Timeout without mouse / keyboard / touch.
// Activity in any tab counts (shared through localStorage). A warning shows one minute before.

const ACTIVITY_EVENTS = ['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart', 'scroll'];
const WARN_BEFORE_MS = 60 * 1000;
const CHECK_EVERY_MS = 5 * 1000;
const WRITE_EVERY_MS = 10 * 1000; // don't write localStorage on every mouse move

export default function IdleLogout() {
  const { logout } = useAuth();
  const navigate = useNavigate();
  const [timeoutMs, setTimeoutMs] = useState(getIdleTimeout);
  const [secondsLeft, setSecondsLeft] = useState(null);
  const lastWrite = useRef(0);
  const loggingOut = useRef(false);

  // Read the hotel's setting (stored as e.g. "30 minutes")
  useEffect(() => {
    let alive = true;
    api.get('/settings').then(({ data }) => {
      if (!alive) return;
      let value;
      Object.values(data || {}).forEach(arr => {
        if (Array.isArray(arr)) arr.forEach(s => { if (s.key === 'session_timeout') value = s.value; });
      });
      const ms = parseTimeout(value);
      setIdleTimeout(ms);
      setTimeoutMs(ms);
    }).catch(() => { /* keep the last known value */ });
    return () => { alive = false; };
  }, []);

  const stayLoggedIn = useCallback(() => {
    lastWrite.current = Date.now();
    markActivity();
    setSecondsLeft(null);
  }, []);

  // Record activity
  useEffect(() => {
    markActivity();
    const onActivity = () => {
      const now = Date.now();
      if (now - lastWrite.current < WRITE_EVERY_MS) return;
      lastWrite.current = now;
      markActivity(now);
    };
    ACTIVITY_EVENTS.forEach(e => window.addEventListener(e, onActivity, { passive: true }));
    return () => ACTIVITY_EVENTS.forEach(e => window.removeEventListener(e, onActivity));
  }, []);

  // Check idle time
  useEffect(() => {
    if (!timeoutMs) { setSecondsLeft(null); return undefined; }
    const check = async () => {
      const idle = Date.now() - getLastActivity();
      const left = timeoutMs - idle;
      if (left <= 0) {
        if (loggingOut.current) return;
        loggingOut.current = true;
        // Come back to this page after logging in again
        try { sessionStorage.setItem('postLoginRedirect', window.location.pathname + window.location.search); } catch { /* ignore */ }
        await logout('idle');
        navigate('/login?idle=1', { replace: true });
        return;
      }
      setSecondsLeft(left <= WARN_BEFORE_MS ? Math.ceil(left / 1000) : null);
    };
    check();
    const id = setInterval(check, CHECK_EVERY_MS);
    // While the warning shows, count down every second
    const fast = setInterval(() => {
      const left = timeoutMs - (Date.now() - getLastActivity());
      if (left > 0) setSecondsLeft(left <= WARN_BEFORE_MS ? Math.ceil(left / 1000) : null);
    }, 1000);
    return () => { clearInterval(id); clearInterval(fast); };
  }, [timeoutMs, logout, navigate]);

  if (secondsLeft == null) return null;

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.55)', zIndex: 2000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div className="card shadow-lg border-0" style={{ width: 380, maxWidth: '92vw' }}>
        <div className="card-body text-center p-4">
          <i className="bi bi-hourglass-split text-warning" style={{ fontSize: 40 }}></i>
          <h5 className="mt-2 mb-1">Still there?</h5>
          <p className="text-muted mb-3">
            You will be logged out in <strong className="text-danger">{secondsLeft}s</strong> because there has been no activity.
          </p>
          <div className="d-flex gap-2 justify-content-center">
            <button className="btn btn-primary" onClick={stayLoggedIn} autoFocus>Stay logged in</button>
            <button className="btn btn-outline-secondary" onClick={async () => { loggingOut.current = true; await logout(); navigate('/login', { replace: true }); }}>
              Log out now
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
