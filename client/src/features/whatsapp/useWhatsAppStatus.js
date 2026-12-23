import { useEffect, useState } from 'react';
import api from '../../services/api';

// One status request per page load, shared by every "Send on WhatsApp" button.
let cached = null;
let pending = null;

export function refreshWhatsAppStatus() {
  pending = api.get('/whatsapp/settings')
    .then(r => { cached = { connected: !!r.data.connected, enabled: !!r.data.enabled }; return cached; })
    .catch(() => { cached = { connected: false, enabled: false }; return cached; });
  return pending;
}

export default function useWhatsAppStatus() {
  const [status, setStatus] = useState(cached);
  useEffect(() => {
    if (cached) return;
    let alive = true;
    (pending || refreshWhatsAppStatus()).then(s => { if (alive) setStatus(s); });
    return () => { alive = false; };
  }, []);
  return status || { connected: false, enabled: false };
}
