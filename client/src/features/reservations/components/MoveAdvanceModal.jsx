import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { useApi } from '../../../hooks/useApi';

/**
 * Guest booked one room but stayed in another: move this booking's advance to the
 * other booking (same payment entries — cash totals don't change) and cancel this one.
 */
const B = { fontWeight: 700, display: 'inline' };

export default function MoveAdvanceModal({ reservation, onClose, onDone }) {
  const api = useApi();
  const [candidates, setCandidates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [targetId, setTargetId] = useState(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const amount = parseFloat(reservation.advance_paid) || 0;
  const fromRoom = reservation.room?.room_number || reservation.room_number || '-';
  const guestName = (r) => (r.guest ? `${r.guest.first_name} ${r.guest.last_name || ''}`.trim() : r.guest_name || 'Guest');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [a, b] = await Promise.all([
          api.get('/reservations', { params: { status: 'checked_in', limit: 200 } }),
          api.get('/reservations', { params: { status: 'confirmed', limit: 200 } }),
        ]);
        const rows = [...(a.data?.data || []), ...(b.data?.data || [])].filter(r => r.id !== reservation.id);
        if (alive) setCandidates(rows);
      } catch {
        toast.error('Could not load bookings');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q
      ? candidates.filter(r => `${r.room?.room_number || ''} ${guestName(r)} ${r.guest?.phone || ''} ${r.reservation_number}`.toLowerCase().includes(q))
      : candidates;
    // Same guest (phone) first, then checked-in
    const phone = reservation.guest?.phone;
    return [...list].sort((x, y) =>
      ((y.guest?.phone && y.guest.phone === phone) - (x.guest?.phone && x.guest.phone === phone))
      || ((y.status === 'checked_in') - (x.status === 'checked_in')));
  }, [candidates, search]); // eslint-disable-line react-hooks/exhaustive-deps

  const target = candidates.find(r => r.id === targetId);

  const submit = async () => {
    if (!target) return;
    if (!window.confirm(`Move ₹${amount.toLocaleString('en-IN')} advance from Room ${fromRoom} to Room ${target.room?.room_number || '-'} (${guestName(target)}) and cancel the Room ${fromRoom} booking?`)) return;
    setSaving(true);
    try {
      const res = await api.put(`/reservations/${reservation.id}/move-advance`, { target_reservation_id: target.id, reason: reason.trim() });
      toast.success(res.data?.message || 'Advance moved');
      onDone && onDone();
      onClose();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to move advance');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal show d-block" style={{ background: 'rgba(0,0,0,0.45)' }} onClick={onClose}>
      <div className="modal-dialog modal-dialog-centered modal-lg" onClick={e => e.stopPropagation()}>
        <div className="modal-content" style={{ borderRadius: 14, overflow: 'hidden' }}>
          <div className="modal-header" style={{ background: 'linear-gradient(135deg, #0ea5e9 0%, #0369a1 100%)', color: '#fff' }}>
            <h5 className="modal-title"><i className="bi bi-arrow-right-circle me-2"></i>Move Advance to Another Room</h5>
            <button type="button" className="btn-close btn-close-white" onClick={onClose}></button>
          </div>
          <div className="modal-body">
            <div className="alert alert-info py-2" style={{ fontSize: 13 }}>
              <div><span style={B}>₹{amount.toLocaleString('en-IN')}</span> advance on <span style={B}>Room {fromRoom}</span> ({guestName(reservation)}, {reservation.reservation_number})
              will move to the booking you pick. The Room {fromRoom} booking is then <span style={B}>cancelled with no refund</span>.
              Cash Ledger / Shift Handover totals do not change.</div>
            </div>
            <input className="form-control form-control-sm mb-2" placeholder="Search room no., guest name or phone…"
              value={search} onChange={e => setSearch(e.target.value)} autoFocus />
            <div style={{ maxHeight: 300, overflowY: 'auto', border: '1px solid #e5e7eb', borderRadius: 8 }}>
              {loading ? (
                <div className="text-center p-4"><span className="spinner-border spinner-border-sm"></span></div>
              ) : shown.length === 0 ? (
                <div className="text-center p-4 text-muted" style={{ fontSize: 13 }}>No checked-in or confirmed bookings found</div>
              ) : shown.map(r => (
                <label key={r.id} className="d-flex align-items-center gap-2 px-3 py-2"
                  style={{ cursor: 'pointer', borderBottom: '1px solid #f1f5f9', background: r.id === targetId ? '#e0f2fe' : undefined, fontSize: 13, margin: 0 }}>
                  <input type="radio" name="moveTarget" checked={r.id === targetId} onChange={() => setTargetId(r.id)} />
                  <strong style={{ minWidth: 70 }}>Room {r.room?.room_number || '-'}</strong>
                  <span style={{ flex: 1 }}>{guestName(r)}{r.guest?.phone ? ` · ${r.guest.phone}` : ''}</span>
                  <span style={{ fontSize: 11, color: '#64748b' }}>{r.reservation_number}</span>
                  <span style={{ fontSize: 10, fontWeight: 700, padding: '1px 8px', borderRadius: 10,
                    background: r.status === 'checked_in' ? '#dbeafe' : '#dcfce7', color: r.status === 'checked_in' ? '#1e40af' : '#15803d' }}>
                    {r.status === 'checked_in' ? 'CHECKED IN' : 'CONFIRMED'}
                  </span>
                </label>
              ))}
            </div>
            <input className="form-control form-control-sm mt-2" placeholder="Reason (optional) — e.g. guest shifted to a bigger room"
              value={reason} onChange={e => setReason(e.target.value)} />
          </div>
          <div className="modal-footer">
            <button className="btn btn-outline-secondary btn-sm" onClick={onClose}>Close</button>
            <button className="btn btn-primary btn-sm" disabled={!target || saving} onClick={submit}>
              {saving ? <span className="spinner-border spinner-border-sm me-1"></span> : <i className="bi bi-arrow-right-circle me-1"></i>}
              Move ₹{amount.toLocaleString('en-IN')}{target ? ` to Room ${target.room?.room_number || '-'}` : ''}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
