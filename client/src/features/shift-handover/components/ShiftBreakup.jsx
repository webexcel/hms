import { useState } from 'react';
import dayjs from 'dayjs';
import { formatCurrency } from '../../../utils/formatters';

const MODES = [
  { key: 'cash', label: 'Cash' },
  { key: 'upi', label: 'UPI' },
  { key: 'card', label: 'Card' },
  { key: 'bank_transfer', label: 'Bank' },
];
// Order = rows of the summary. `out` rows reduce cash.
const KINDS = {
  advance: { label: 'Room Advance', color: '#16a34a' },
  checkout: { label: 'Room Payment / Check-out', color: '#0d9488' },
  banquet_advance: { label: 'Banquet Advance', color: '#ca8a04' },
  banquet_payment: { label: 'Banquet Payment', color: '#a16207' },
  restaurant: { label: 'Restaurant (walk-in)', color: '#059669' },
  other: { label: 'Other Received (OTA / misc)', color: '#0284c7' },
  refund: { label: 'Refund', color: '#dc2626', out: true },
  hr: { label: 'Given to HR', color: '#d97706', out: true },
  expense: { label: 'FO Expense', color: '#7c3aed', out: true },
};
const modeKey = (m) => {
  const s = String(m || 'cash').toLowerCase();
  if (s === 'gpay') return 'upi';
  if (s === 'bank') return 'bank_transfer';
  return s;
};
const modeLabel = (m) => (MODES.find(x => x.key === modeKey(m))?.label) || (m === 'ota_collected' ? 'OTA' : m);

/** Every transaction of the open (unsaved) shift, with totals by type and payment mode. */
export default function ShiftBreakup({ report, openingBalance = 0 }) {
  const [filter, setFilter] = useState('all');
  if (!report) return null;

  const rows = [
    ...(report.payments || []).map(p => ({
      kind: p.kind || (p.type === 'refund' ? 'refund' : 'checkout'),
      at: p.at,
      who: [p.guest_name, p.room_number ? `Room ${p.room_number}` : null].filter(Boolean).join(' · '),
      ref: [p.invoice_number, p.reference].filter(Boolean).join(' · '),
      note: p.notes,
      mode: p.mode,
      amount: p.amount,
      staff: p.staff,
    })),
    ...(report.restaurant_orders || []).map(o => ({
      kind: 'restaurant', at: o.at, who: 'Walk-in', ref: o.order_number, mode: o.mode, amount: o.amount,
    })),
    ...(report.other_receipts || []).map(o => ({
      kind: 'other', at: o.created_at || o.createdAt, who: [o.source, o.received_from].filter(Boolean).join(' · '), note: o.notes, mode: o.payment_method || 'cash', amount: parseFloat(o.amount) || 0,
    })),
    ...(report.hr_handovers || []).map(h => ({
      kind: 'hr', at: h.created_at || h.createdAt, who: h.given_to, note: h.notes, mode: 'cash', amount: parseFloat(h.amount) || 0,
    })),
    ...(report.fo_expenses || []).map(e => ({
      kind: 'expense', at: e.created_at || e.createdAt, who: e.paid_to || e.category, note: e.description, ref: e.bill_reference, mode: 'cash', amount: parseFloat(e.amount) || 0,
    })),
  ].sort((a, b) => new Date(a.at) - new Date(b.at));

  // Summary matrix: kind × mode
  const grid = {};
  for (const r of rows) {
    const m = modeKey(r.mode);
    if (!MODES.some(x => x.key === m)) continue; // OTA-collected money never reaches the desk
    grid[r.kind] = grid[r.kind] || { count: 0, total: 0 };
    grid[r.kind][m] = (grid[r.kind][m] || 0) + r.amount;
    grid[r.kind].total += r.amount;
    grid[r.kind].count += 1;
  }
  const kindsPresent = Object.keys(KINDS).filter(k => grid[k]);
  const net = (m) => kindsPresent.reduce((s, k) => s + (KINDS[k].out ? -1 : 1) * (grid[k][m] || 0), 0);
  const opening = parseFloat(openingBalance) || 0; // carried-forward cash in the drawer
  const netWithOpening = (m) => net(m) + (m === 'cash' ? opening : 0);
  const netTotal = MODES.reduce((s, x) => s + netWithOpening(x.key), 0);
  const shown = filter === 'all' ? rows : rows.filter(r => r.kind === filter);
  const cell = (v, out) => (v ? <span style={{ color: out ? '#dc2626' : undefined }}>{out ? '- ' : ''}{formatCurrency(v)}</span> : <span style={{ color: '#cbd5e1' }}>-</span>);

  return (
    <div className="fa-section">
      <div className="fa-section-title" style={{ background: '#f8fafc', borderColor: '#334155' }}>
        <i className="bi bi-list-columns-reverse me-2"></i>Transaction Breakup — this shift ({rows.length})
      </div>

      {rows.length === 0 && !opening ? <div className="fa-empty">No transactions yet in this shift</div> : (
        <>
          <table className="fa-table" style={{ marginBottom: 12 }}>
            <thead>
              <tr style={{ background: '#f1f5f9' }}>
                <th style={{ textAlign: 'left' }}>Type</th>
                <th style={{ textAlign: 'center', width: 50 }}>No.</th>
                {MODES.map(m => <th key={m.key} style={{ textAlign: 'right' }}>{m.label}</th>)}
                <th style={{ textAlign: 'right' }}>Total</th>
              </tr>
            </thead>
            <tbody>
              <tr style={{ background: '#f0fdf4' }}>
                <td><span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 4, background: '#334155', marginRight: 6 }}></span>Opening Balance <span style={{ fontSize: 10, color: '#16a34a' }}>(prev closing)</span></td>
                <td></td>
                {MODES.map(m => <td key={m.key} style={{ textAlign: 'right' }}>{cell(m.key === 'cash' ? opening : 0)}</td>)}
                <td style={{ textAlign: 'right', fontWeight: 600 }}>{cell(opening)}</td>
              </tr>
              {kindsPresent.map(k => (
                <tr key={k} style={{ cursor: 'pointer', background: filter === k ? '#eff6ff' : undefined }} onClick={() => setFilter(filter === k ? 'all' : k)}>
                  <td><span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 4, background: KINDS[k].color, marginRight: 6 }}></span>{KINDS[k].label}</td>
                  <td style={{ textAlign: 'center' }}>{grid[k].count}</td>
                  {MODES.map(m => <td key={m.key} style={{ textAlign: 'right' }}>{cell(grid[k][m.key], KINDS[k].out)}</td>)}
                  <td style={{ textAlign: 'right', fontWeight: 600 }}>{cell(grid[k].total, KINDS[k].out)}</td>
                </tr>
              ))}
              <tr className="fa-total-row" style={{ background: '#f1f5f9', fontWeight: 700 }}>
                <td>Net (opening + in − out)</td>
                <td></td>
                {MODES.map(m => <td key={m.key} style={{ textAlign: 'right' }}>{formatCurrency(netWithOpening(m.key))}</td>)}
                <td style={{ textAlign: 'right' }}>{formatCurrency(netTotal)}</td>
              </tr>
            </tbody>
          </table>
          <div className="d-print-none" style={{ fontSize: 11, color: '#64748b', marginBottom: 8 }}>
            Click a type to see only those. Banquet advance is counted in Cash Advance above, banquet payment in Cash at Check-out.
            {filter !== 'all' && <button className="btn btn-link btn-sm p-0 ms-2" style={{ fontSize: 11 }} onClick={() => setFilter('all')}>Show all</button>}
          </div>

          <table className="fa-table">
            <thead>
              <tr style={{ background: '#f1f5f9' }}>
                <th style={{ textAlign: 'left', width: 70 }}>Time</th>
                <th style={{ textAlign: 'left' }}>Type</th>
                <th style={{ textAlign: 'left' }}>Guest / Details</th>
                <th style={{ textAlign: 'left' }}>Ref</th>
                <th style={{ textAlign: 'left' }}>Mode</th>
                <th style={{ textAlign: 'left' }}>By</th>
                <th style={{ textAlign: 'right' }}>Amount</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r, i) => {
                const k = KINDS[r.kind] || { label: r.kind, color: '#64748b' };
                return (
                  <tr key={i}>
                    <td style={{ whiteSpace: 'nowrap' }}>{r.at ? dayjs(r.at).format('hh:mm A') : ''}<div style={{ fontSize: 10, color: '#94a3b8' }}>{r.at ? dayjs(r.at).format('DD MMM') : ''}</div></td>
                    <td><span style={{ color: k.color, fontWeight: 600, fontSize: 12 }}>{k.label}</span></td>
                    <td>{r.who || '-'}{r.note && <div style={{ fontSize: 11, color: '#64748b' }}>{r.note}</div>}</td>
                    <td style={{ fontSize: 11, color: '#64748b' }}>{r.ref || ''}</td>
                    <td style={{ fontSize: 12 }}>{modeLabel(r.mode)}</td>
                    <td style={{ fontSize: 11, color: '#64748b' }}>{r.staff || ''}</td>
                    <td style={{ textAlign: 'right', fontWeight: 600, whiteSpace: 'nowrap', color: k.out ? '#dc2626' : '#16a34a' }}>{k.out ? '- ' : ''}{formatCurrency(r.amount)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
