import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import api from '../../../services/api';

export const GUEST_ORDERS_CHANGED = 'guest-orders-changed'; // the number waiting has changed
const RECHECK = 'guest-orders-recheck';
export const recheckGuestOrders = () => window.dispatchEvent(new Event(RECHECK));

/** Shown only while food orders placed by guests on WhatsApp are waiting. */
export default function GuestOrdersButton() {
  const navigate = useNavigate();
  const [waiting, setWaiting] = useState(0);
  const last = useRef(0);

  useEffect(() => {
    const load = () => api.get('/restaurant/orders/guest-pending').then((r) => {
      const n = r.data.orders || 0;
      if (n === last.current) return;
      if (n > last.current) {
        toast(`${n} guest food order${n === 1 ? '' : 's'} waiting`, { id: 'guest-orders', icon: '🍽️', duration: 15000 });
      } else {
        toast.dismiss('guest-orders');
      }
      last.current = n;
      setWaiting(n);
      window.dispatchEvent(new Event(GUEST_ORDERS_CHANGED));
    }).catch(() => {});
    load();
    const t = setInterval(load, 30000); // also in a background tab: food can't wait
    window.addEventListener(RECHECK, load);
    return () => {
      clearInterval(t);
      window.removeEventListener(RECHECK, load);
    };
  }, []);

  if (!waiting) return null;
  const label = `${waiting} guest food order${waiting === 1 ? '' : 's'} waiting`;
  return (
    <button className="header-icon-btn position-relative" title={label} aria-label={label} onClick={() => navigate('/restaurant')}>
      <i className="bi bi-cup-hot"></i>
      <span className="position-absolute badge rounded-pill bg-danger" style={{ top: 0, right: 0, fontSize: 10 }}>{waiting}</span>
    </button>
  );
}
