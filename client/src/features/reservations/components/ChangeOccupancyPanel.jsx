import { useState } from 'react';
import toast from 'react-hot-toast';
import { useApi } from '../../../hooks/useApi';
import { formatCurrency } from '../../../utils/formatters';

const OCC = [
  { adults: 1, label: 'Single', rate: 'single_rate', misc: 'single_misc' },
  { adults: 2, label: 'Double', rate: 'double_rate', misc: 'double_misc' },
  { adults: 3, label: 'Triple', rate: 'triple_rate', misc: 'triple_misc' },
];
const occFor = (a) => OCC[Math.min(Math.max(a, 1), 3) - 1];
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const dayDiff = (a, b) => Math.round((new Date(a) - new Date(b)) / 86400000);

// Room's tariff for this many adults (same rule as booking), GST extra
export const rateForAdults = (room, adults) => {
  if (!room) return 0;
  const o = occFor(adults);
  return parseFloat(room[o.rate]) || parseFloat(room.double_rate || room.base_rate || room.single_rate || room.triple_rate) || 0;
};

/**
 * Change Single / Double / Triple for a checked-in guest. Updates the bill's room and misc lines
 * from today (earlier nights keep the old rate) or for the whole stay.
 */
export default function ChangeOccupancyPanel({ reservation, room, onDone, onCancel }) {
  const { put } = useApi();
  const curAdults = parseInt(reservation?.adults) || 2;
  const curRate = parseFloat(reservation?.rate_per_night) || 0;
  const isComp = !!reservation?.is_complimentary;
  const [adults, setAdults] = useState(Math.min(curAdults + 1, 3));
  const [rate, setRate] = useState(() => rateForAdults(room, Math.min(curAdults + 1, 3)));
  const [from, setFrom] = useState('today');
  const [saving, setSaving] = useState(false);

  const nights = parseInt(reservation?.nights) || Math.max(1, dayDiff(reservation?.check_out_date, reservation?.check_in_date));
  const elapsed = Math.min(nights, Math.max(0, dayDiff(istToday(), String(reservation?.check_in_date || '').slice(0, 10))));
  const canSplit = elapsed > 0 && elapsed < nights; // nights left after tonight's change
  const whole = from === 'whole_stay' || !canSplit;
  const changeNights = whole ? nights : nights - elapsed;
  const newRate = parseFloat(rate) || 0;
  const miscDiff = (parseFloat(room?.[occFor(adults).misc]) || 0) - (parseFloat(room?.[occFor(curAdults).misc]) || 0);
  const diff = isComp ? 0 : Math.round(((newRate - curRate) * 1.05 + miscDiff) * changeNights);
  const unchanged = adults === curAdults && (isComp || newRate === curRate);

  const pick = (a) => { setAdults(a); setRate(rateForAdults(room, a)); };

  const save = async () => {
    if (!isComp && !(newRate > 0)) { toast.error('Enter the new rate per night'); return; }
    try {
      setSaving(true);
      const res = await put(`/reservations/${reservation.id}/occupancy`, { adults, rate_per_night: newRate, from: whole ? 'whole_stay' : 'today' }, { silent: true });
      toast.success(res.data?.message || 'Occupancy changed');
      if (onDone) onDone(res.data, { adults, rate_per_night: isComp ? curRate : newRate });
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to change occupancy');
    } finally {
      setSaving(false);
    }
  };

  const btn = (active) => ({
    flex: 1, borderRadius: 8, fontSize: 13, fontWeight: 600, padding: '6px 0',
    border: `1px solid ${active ? '#7c3aed' : '#cbd5e1'}`, background: active ? '#7c3aed' : '#fff', color: active ? '#fff' : '#334155',
  });

  return (
    <div>
      <div style={{ fontSize: 12, color: '#64748b', marginBottom: 8 }}>
        Now: <strong>{occFor(curAdults).label}</strong> ({curAdults} adult{curAdults > 1 ? 's' : ''}){!isComp && <> @ {formatCurrency(curRate)}/night + GST</>}
      </div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
        {OCC.map(o => (
          <button key={o.adults} type="button" style={btn(adults === o.adults)} onClick={() => pick(o.adults)}>
            {o.label}{o.adults === curAdults ? ' (now)' : ''}
          </button>
        ))}
      </div>
      <div className="row g-2 align-items-end" style={{ marginBottom: 10 }}>
        {!isComp && (
          <div className="col-6">
            <label style={{ fontSize: 11, color: '#64748b' }}>New rate / night (before GST)</label>
            <input type="number" min="0" className="form-control form-control-sm" style={{ borderRadius: 8 }}
              value={rate} onChange={e => setRate(e.target.value)} />
            <small style={{ fontSize: 11, color: '#64748b' }}>{formatCurrency(Math.round(newRate * 1.05))} incl. GST</small>
          </div>
        )}
        <div className={isComp ? 'col-12' : 'col-6'}>
          <label style={{ fontSize: 11, color: '#64748b' }}>Apply</label>
          {canSplit ? (
            <select className="form-select form-select-sm" style={{ borderRadius: 8 }} value={from} onChange={e => setFrom(e.target.value)}>
              <option value="today">From tonight ({nights - elapsed} night{nights - elapsed !== 1 ? 's' : ''})</option>
              <option value="whole_stay">Whole stay ({nights} night{nights !== 1 ? 's' : ''})</option>
            </select>
          ) : (
            <div style={{ fontSize: 13, padding: '5px 0' }}>Whole stay ({nights} night{nights !== 1 ? 's' : ''})</div>
          )}
          <small style={{ fontSize: 11, color: 'transparent' }}>.</small>
        </div>
      </div>
      {!isComp && !unchanged && (
        <div style={{ fontSize: 12, color: diff >= 0 ? '#b45309' : '#15803d', marginBottom: 10 }}>
          About {diff >= 0 ? '+' : '−'}{formatCurrency(Math.abs(diff))} on the bill ({changeNights} night{changeNights !== 1 ? 's' : ''}{miscDiff ? ', incl. misc' : ''})
        </div>
      )}
      <div style={{ display: 'flex', gap: 8 }}>
        {onCancel && <button type="button" className="btn btn-sm btn-outline-secondary" style={{ borderRadius: 8 }} onClick={onCancel}>Cancel</button>}
        <button type="button" className="btn btn-sm flex-fill" disabled={saving || unchanged}
          style={{ background: '#7c3aed', color: '#fff', borderRadius: 8, fontWeight: 600 }} onClick={save}>
          {saving ? <span className="spinner-border spinner-border-sm"></span> : `Change to ${occFor(adults).label}`}
        </button>
      </div>
    </div>
  );
}
