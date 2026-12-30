import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../services/api';

const CHANGED = 'whatsapp-unread-changed';
export const notifyUnreadChanged = () => window.dispatchEvent(new Event(CHANGED));

/** Header icon with the number of guest messages nobody has opened yet. */
export default function WhatsAppUnreadButton() {
  const navigate = useNavigate();
  const [unread, setUnread] = useState(0);

  useEffect(() => {
    const load = () => {
      if (document.hidden) return;
      api.get('/whatsapp/unread').then(r => setUnread(r.data.unread || 0)).catch(() => {});
    };
    load();
    const t = setInterval(load, 30000);
    window.addEventListener(CHANGED, load);
    document.addEventListener('visibilitychange', load);
    return () => {
      clearInterval(t);
      window.removeEventListener(CHANGED, load);
      document.removeEventListener('visibilitychange', load);
    };
  }, []);

  const label = unread ? `${unread} unread WhatsApp message${unread === 1 ? '' : 's'}` : 'WhatsApp';
  return (
    <button className="header-icon-btn position-relative" title={label} aria-label={label} onClick={() => navigate('/whatsapp')}>
      <i className="bi bi-whatsapp"></i>
      {unread > 0 && (
        <span className="position-absolute badge rounded-pill bg-danger" style={{ top: 0, right: 0, fontSize: 10 }}>
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </button>
  );
}
