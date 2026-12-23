import { useState, useEffect, useCallback, useMemo } from 'react';
import dayjs from 'dayjs';
import { Modal } from 'react-bootstrap';
import toast from 'react-hot-toast';
import useDocumentTitle from '../hooks/useDocumentTitle';
import { useApi } from '../hooks/useApi';
import { useAuth } from '../context/AuthContext';
import { formatCurrency, formatDate } from '../utils/formatters';

// One place for OTA bookings: what each OTA owes the hotel, payouts received, commission.

const STATES = [
  { value: 'owed', label: 'Owed by OTA' },
  { value: 'settled', label: 'Settled' },
  { value: 'upcoming', label: 'Upcoming' },
  { value: 'guest_due', label: 'Guest to pay' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'all', label: 'All' },
];
const STATE_STYLE = {
  owed: { bg: '#fef3c7', fg: '#92400e', label: 'Owed by OTA' },
  settled: { bg: '#dcfce7', fg: '#166534', label: 'Settled' },
  upcoming: { bg: '#e0e7ff', fg: '#3730a3', label: 'Upcoming' },
  guest_due: { bg: '#fee2e2', fg: '#991b1b', label: 'Guest to pay' },
  no_bill: { bg: '#f1f5f9', fg: '#475569', label: 'No bill' },
  cancelled: { bg: '#f1f5f9', fg: '#64748b', label: 'Cancelled' },
};
const r2 = (n) => Math.round((parseFloat(n) || 0) * 100) / 100;

function Tile({ label, value, color, sub }) {
  return (
    <div style={{ flex: '1 1 150px', background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: '12px 16px' }}>
      <div style={{ fontSize: 11, color: '#64748b', textTransform: 'uppercase', letterSpacing: 0.5 }}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 800, color: color || '#0f172a' }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: '#94a3b8' }}>{sub}</div>}
    </div>
  );
}

function PayoutModal({ rows, onClose, onDone, deskOnly }) {
  const { post } = useApi();
  const [receivedOn, setReceivedOn] = useState(dayjs().format('YYYY-MM-DD'));
  const [reference, setReference] = useState('');
  const [receivedAs, setReceivedAs] = useState(deskOnly ? 'cash' : 'bank');
  const [receivedFrom, setReceivedFrom] = useState('');
  const atDesk = receivedAs !== 'bank';
  const today = dayjs().format('YYYY-MM-DD');
  const changeReceivedAs = (v) => { setReceivedAs(v); if (v !== 'bank') setReceivedOn(today); };
  const [notes, setNotes] = useState('');
  const [pct, setPct] = useState('');
  const [lines, setLines] = useState(() => rows.map(r => ({ ...r, commission: '', payout: String(r.owed) })));
  const [saving, setSaving] = useState(false);

  // Commission % of the bill total fills every line; payout = owed − commission
  const applyPct = (v) => {
    setPct(v);
    const p = parseFloat(v);
    setLines(ls => ls.map(l => {
      if (!(p >= 0)) return l;
      const c = Math.min(l.owed, r2(l.grand_total * p / 100));
      return { ...l, commission: String(c), payout: String(r2(l.owed - c)) };
    }));
  };
  const setLine = (id, field, v) => setLines(ls => ls.map(l => {
    if (l.reservation_id !== id) return l;
    const next = { ...l, [field]: v };
    if (field === 'commission') next.payout = String(Math.max(0, r2(l.owed - (parseFloat(v) || 0))));
    return next;
  }));

  const totalPayout = r2(lines.reduce((s, l) => s + (parseFloat(l.payout) || 0), 0));
  const totalCommission = r2(lines.reduce((s, l) => s + (parseFloat(l.commission) || 0), 0));
  const over = lines.filter(l => (parseFloat(l.payout) || 0) + (parseFloat(l.commission) || 0) > l.owed + 0.5);

  const save = async () => {
    if (over.length) return toast.error(`Payout + commission is more than owed for ${over.map(l => l.reservation_number).join(', ')}`);
    if (!(totalPayout + totalCommission > 0)) return toast.error('Enter the payout received');
    setSaving(true);
    try {
      const res = await post('/ota/settle', {
        received_on: atDesk ? today : receivedOn, reference: reference.trim(), notes: notes.trim(),
        received_as: receivedAs, received_from: atDesk ? receivedFrom.trim() : undefined,
        items: lines.map(l => ({ billing_id: l.billing_id, payout: parseFloat(l.payout) || 0, commission: parseFloat(l.commission) || 0 })),
      }, { silent: true });
      toast.success(res.data?.message || 'Payout recorded');
      onDone();
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to record payout');
    } finally {
      setSaving(false);
    }
  };

  const otas = [...new Set(rows.map(r => r.ota))];
  return (
    <Modal show onHide={onClose} size="lg" centered>
      <Modal.Header closeButton>
        <Modal.Title style={{ fontSize: 18 }}>
          <i className="bi bi-bank me-2"></i>Record payout from {otas.join(', ')}
        </Modal.Title>
      </Modal.Header>
      <Modal.Body>
        {otas.length > 1 && (
          <div className="alert alert-warning py-2" style={{ fontSize: 13 }}>Bookings from more than one OTA are selected — one transfer usually comes from one OTA.</div>
        )}
        <div className="mb-3">
          <label className="form-label" style={{ fontSize: 12, fontWeight: 600 }}>Received as</label>
          <div className="btn-group btn-group-sm d-flex" role="group">
            {[['bank', 'bi-bank', 'Bank transfer'], ['cash', 'bi-cash-stack', 'Cash at front desk'], ['upi', 'bi-phone', 'UPI at front desk']].filter(([v]) => !deskOnly || v !== 'bank').map(([v, icon, label]) => (
              <button key={v} type="button" className={`btn ${receivedAs === v ? 'btn-dark' : 'btn-outline-secondary'}`} onClick={() => changeReceivedAs(v)}>
                <i className={`bi ${icon} me-1`}></i>{label}
              </button>
            ))}
          </div>
          {atDesk && (
            <div className="alert alert-success py-2 mt-2 mb-0" style={{ fontSize: 12 }}>
              <i className="bi bi-cash-coin me-1"></i>
              The payout total is also added to <strong>today's shift report</strong> (Format A → Other Cash Received
              {receivedAs === 'cash' ? ', counted in the closing cash' : ', shown under Digital'}).
            </div>
          )}
        </div>
        <div className="row g-2 mb-3">
          <div className="col-md-3">
            <label className="form-label" style={{ fontSize: 12, fontWeight: 600 }}>Received on</label>
            <input type="date" className="form-control form-control-sm" value={atDesk ? today : receivedOn} max={today} disabled={atDesk}
              onChange={e => setReceivedOn(e.target.value)} title={atDesk ? 'Money received at the desk goes in today\'s shift' : ''} />
          </div>
          <div className="col-md-4">
            {atDesk ? (
              <>
                <label className="form-label" style={{ fontSize: 12, fontWeight: 600 }}>Given by (OTA person / agent)</label>
                <input className="form-control form-control-sm" value={receivedFrom} onChange={e => setReceivedFrom(e.target.value)} placeholder="optional" />
              </>
            ) : (
              <>
                <label className="form-label" style={{ fontSize: 12, fontWeight: 600 }}>Bank reference / UTR</label>
                <input className="form-control form-control-sm" value={reference} onChange={e => setReference(e.target.value)} placeholder="e.g. UTR 4321…" />
              </>
            )}
          </div>
          <div className="col-md-2">
            <label className="form-label" style={{ fontSize: 12, fontWeight: 600 }}>Commission %</label>
            <input type="number" className="form-control form-control-sm" value={pct} min="0" max="50" step="0.01" onChange={e => applyPct(e.target.value)} placeholder="optional" />
          </div>
          <div className="col-md-3">
            <label className="form-label" style={{ fontSize: 12, fontWeight: 600 }}>Note</label>
            <input className="form-control form-control-sm" value={notes} onChange={e => setNotes(e.target.value)} placeholder="optional" />
          </div>
        </div>
        <table className="table table-sm align-middle" style={{ fontSize: 13 }}>
          <thead>
            <tr>
              <th>Booking</th>
              <th className="text-end">Bill</th>
              <th className="text-end">Owed</th>
              <th className="text-end" style={{ width: 130 }}>Commission</th>
              <th className="text-end" style={{ width: 140 }}>Payout received</th>
            </tr>
          </thead>
          <tbody>
            {lines.map(l => {
              const bad = (parseFloat(l.payout) || 0) + (parseFloat(l.commission) || 0) > l.owed + 0.5;
              return (
                <tr key={l.reservation_id}>
                  <td>
                    <div style={{ fontWeight: 600 }}>{l.guest || '—'} <span className="text-muted" style={{ fontWeight: 400 }}>· Room {l.room || '-'}</span></div>
                    <div className="text-muted" style={{ fontSize: 11 }}>{l.reservation_number} · {formatDate(l.check_in_date, 'DD MMM')} → {formatDate(l.check_out_date, 'DD MMM')}</div>
                  </td>
                  <td className="text-end">{formatCurrency(l.grand_total)}</td>
                  <td className="text-end" style={{ fontWeight: 600 }}>{formatCurrency(l.owed)}</td>
                  <td><input type="number" min="0" step="0.01" className="form-control form-control-sm text-end" value={l.commission} onChange={e => setLine(l.reservation_id, 'commission', e.target.value)} placeholder="0" /></td>
                  <td><input type="number" min="0" step="0.01" className={`form-control form-control-sm text-end${bad ? ' is-invalid' : ''}`} value={l.payout} onChange={e => setLine(l.reservation_id, 'payout', e.target.value)} /></td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr style={{ fontWeight: 700 }}>
              <td colSpan={3} className="text-end">Total</td>
              <td className="text-end">{formatCurrency(totalCommission)}</td>
              <td className="text-end" style={{ color: '#166534' }}>{formatCurrency(totalPayout)}</td>
            </tr>
          </tfoot>
        </table>
        <div className="text-muted" style={{ fontSize: 12 }}>
          <i className="bi bi-info-circle me-1"></i>
          {atDesk
            ? 'The payout total should match the money handed over at the desk. '
            : 'The payout total should match the amount credited in the bank. Bank payouts are not front-desk cash and don\'t appear in shift reports. '}
          Commission is what the OTA kept. Payout + commission closes the booking; anything left stays as owed.
        </div>
      </Modal.Body>
      <Modal.Footer>
        <button className="btn btn-outline-secondary" onClick={onClose}>Cancel</button>
        <button className="btn btn-success" onClick={save} disabled={saving}>
          {saving ? 'Saving…' : <><i className="bi bi-check2-circle me-1"></i>Record payout {formatCurrency(totalPayout)}</>}
        </button>
      </Modal.Footer>
    </Modal>
  );
}

export default function OtaBookingsPage() {
  useDocumentTitle('OTA Bookings & Payouts');
  const { get, del, patch } = useApi();
  const { user } = useAuth();
  const canRecord = ['admin', 'manager'].includes(user?.role);
  // Front desk can record payouts the OTA hands over at the desk (cash/UPI), not bank transfers
  const canPayout = canRecord || user?.role === 'front_desk';

  const [from, setFrom] = useState(dayjs().subtract(12, 'month').startOf('month').format('YYYY-MM-DD'));
  const [to, setTo] = useState(dayjs().add(1, 'month').format('YYYY-MM-DD'));
  const [ota, setOta] = useState('');
  const [state, setState] = useState('owed');
  const [q, setQ] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState({});
  const [payoutRows, setPayoutRows] = useState(null);
  const [expanded, setExpanded] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ from, to, state });
      if (ota) params.set('ota', ota);
      if (q.trim()) params.set('q', q.trim());
      const res = await get(`/ota/transactions?${params}`);
      setData(res.data);
      setSelected({});
    } catch { /* toast shown */ } finally {
      setLoading(false);
    }
  }, [from, to, ota, state, q]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const t = setTimeout(load, q ? 300 : 0);
    return () => clearTimeout(t);
  }, [load]); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = data?.rows || [];
  const owedRows = rows.filter(r => r.state === 'owed' && r.billing_id);
  const chosen = useMemo(() => rows.filter(r => selected[r.reservation_id]), [rows, selected]);
  const allChosen = owedRows.length > 0 && owedRows.every(r => selected[r.reservation_id]);

  const toggleMode = async (r) => {
    const next = r.ota_payment === 'pay_at_hotel' ? 'prepaid' : 'pay_at_hotel';
    if (!window.confirm(`${r.reservation_number}: change to "${next === 'prepaid' ? `Prepaid by ${r.ota}` : 'Pay at hotel'}"?`)) return;
    try {
      await patch(`/reservations/${r.reservation_id}/ota-payment`, { ota_payment: next });
      toast.success('Updated');
      load();
    } catch { /* toast shown */ }
  };

  const removeEntry = async (p, kind) => {
    if (!window.confirm(`Remove this ${kind} of ${formatCurrency(p.amount)}?${p.reference ? `\nRef: ${p.reference}` : ''}\n\nThe booking goes back to owed.`)) return;
    try {
      const res = await del(`/ota/payments/${p.id}`);
      toast.success(res.data?.message || 'Removed');
      load();
    } catch { /* toast shown */ }
  };

  const s = data?.summary;
  return (
    <div className="container-fluid py-3">
      <div className="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-3">
        <div>
          <h4 className="mb-0" style={{ fontWeight: 700 }}><i className="bi bi-globe2 me-2"></i>OTA Bookings & Payouts</h4>
          <div className="text-muted" style={{ fontSize: 13 }}>Every booking from Agoda, MakeMyTrip, Booking.com… with what the OTA owes and what it has paid.</div>
        </div>
        {canPayout && (
          <button className="btn btn-success" disabled={!chosen.length} onClick={() => setPayoutRows(chosen)}>
            <i className="bi bi-bank me-1"></i>Record payout{chosen.length ? ` (${chosen.length})` : ''}
          </button>
        )}
      </div>

      {/* Per-OTA position */}
      {data?.by_ota?.length > 0 && (
        <div className="d-flex flex-wrap gap-2 mb-3">
          {data.by_ota.map(o => (
            <button key={o.ota} type="button" onClick={() => setOta(ota === o.ota ? '' : o.ota)}
              style={{ border: `1px solid ${ota === o.ota ? '#6d28d9' : '#e2e8f0'}`, background: ota === o.ota ? '#f5f3ff' : '#fff', borderRadius: 10, padding: '6px 12px', textAlign: 'left', fontSize: 12 }}>
              <div style={{ fontWeight: 700, color: '#6d28d9' }}>{o.ota}</div>
              <div>{o.bookings} booking{o.bookings !== 1 ? 's' : ''} · owes <strong style={{ color: o.owed > 0 ? '#b45309' : '#166534' }}>{formatCurrency(o.owed)}</strong></div>
            </button>
          ))}
        </div>
      )}

      {s && (
        <div className="d-flex flex-wrap gap-2 mb-3">
          <Tile label="Bookings" value={s.bookings} />
          <Tile label="Bill value" value={formatCurrency(s.business)} />
          <Tile label="Paid at hotel" value={formatCurrency(s.guest_paid)} sub="guest paid at the desk" />
          <Tile label="Commission" value={formatCurrency(s.commission)} color="#7c3aed" />
          <Tile label="Payout received" value={formatCurrency(s.received)} color="#166534" />
          <Tile label="Owed by OTA" value={formatCurrency(s.owed)} color={s.owed > 0 ? '#b45309' : '#166534'} sub={`${s.owed_bookings} booking${s.owed_bookings !== 1 ? 's' : ''}`} />
        </div>
      )}

      {/* Filters */}
      <div className="d-flex flex-wrap gap-2 align-items-center mb-2">
        <div className="btn-group btn-group-sm">
          {STATES.map(st => (
            <button key={st.value} className={`btn ${state === st.value ? 'btn-dark' : 'btn-outline-secondary'}`} onClick={() => setState(st.value)}>{st.label}</button>
          ))}
        </div>
        <select className="form-select form-select-sm" style={{ width: 160 }} value={ota} onChange={e => setOta(e.target.value)}>
          <option value="">All OTAs</option>
          {(data?.otas || []).map(o => <option key={o} value={o}>{o}</option>)}
        </select>
        <span style={{ fontSize: 12, color: '#64748b' }}>Check-in</span>
        <input type="date" className="form-control form-control-sm" style={{ width: 145 }} value={from} onChange={e => setFrom(e.target.value)} />
        <span style={{ fontSize: 12, color: '#64748b' }}>to</span>
        <input type="date" className="form-control form-control-sm" style={{ width: 145 }} value={to} onChange={e => setTo(e.target.value)} />
        <input className="form-control form-control-sm" style={{ width: 220 }} value={q} onChange={e => setQ(e.target.value)} placeholder="Search guest, room, booking, UTR…" />
      </div>

      <div className="table-responsive" style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12 }}>
        <table className="table table-sm table-hover align-middle mb-0" style={{ fontSize: 13 }}>
          <thead style={{ background: '#f8fafc' }}>
            <tr>
              {canPayout && (
                <th style={{ width: 32 }}>
                  <input type="checkbox" className="form-check-input" checked={allChosen} disabled={!owedRows.length}
                    onChange={e => setSelected(e.target.checked ? Object.fromEntries(owedRows.map(r => [r.reservation_id, true])) : {})} />
                </th>
              )}
              <th>Guest / Booking</th>
              <th>Stay</th>
              <th>OTA</th>
              <th className="text-end">Bill</th>
              <th className="text-end">Paid at hotel</th>
              <th className="text-end">Commission</th>
              <th className="text-end">Payout recd.</th>
              <th className="text-end">Owed by OTA</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {loading && !rows.length ? (
              <tr><td colSpan={11} className="text-center py-4 text-muted">Loading…</td></tr>
            ) : !rows.length ? (
              <tr><td colSpan={11} className="text-center py-4 text-muted">No OTA bookings for these filters</td></tr>
            ) : rows.map(r => {
              const st = STATE_STYLE[r.state] || STATE_STYLE.settled;
              const open = expanded === r.reservation_id;
              const entries = [...r.payouts.map(p => ({ ...p, kind: 'payout' })), ...r.commissions.map(p => ({ ...p, kind: 'commission' }))];
              return [
                <tr key={r.reservation_id} style={selected[r.reservation_id] ? { background: '#f0fdf4' } : undefined}>
                  {canPayout && (
                    <td>
                      <input type="checkbox" className="form-check-input" disabled={r.state !== 'owed' || !r.billing_id}
                        checked={!!selected[r.reservation_id]} onChange={e => setSelected(sel => ({ ...sel, [r.reservation_id]: e.target.checked }))} />
                    </td>
                  )}
                  <td>
                    <div style={{ fontWeight: 600 }}>{r.guest || '—'}{r.room && <span className="text-muted" style={{ fontWeight: 400 }}> · Room {r.room}</span>}</div>
                    <div className="text-muted" style={{ fontSize: 11 }}>
                      {r.reservation_number}{r.ota_booking_id ? ` · OTA #${r.ota_booking_id}` : ''}{r.group_id ? ' · Group' : ''}
                    </div>
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }}>{formatDate(r.check_in_date, 'DD MMM')} → {formatDate(r.check_out_date, 'DD MMM YY')}</td>
                  <td>
                    <div style={{ fontWeight: 600, color: '#6d28d9' }}>{r.ota}</div>
                    <button type="button" className="btn btn-link p-0" style={{ fontSize: 11 }} disabled={!canRecord} onClick={() => toggleMode(r)}
                      title={canRecord ? 'Click to change' : ''}>
                      {r.ota_payment === 'pay_at_hotel' ? 'Pay at hotel' : 'Prepaid by OTA'}
                    </button>
                  </td>
                  <td className="text-end">{r.billing_id ? formatCurrency(r.grand_total) : '—'}</td>
                  <td className="text-end">{r.guest_paid ? formatCurrency(r.guest_paid) : '—'}</td>
                  <td className="text-end" style={{ color: '#7c3aed' }}>{r.commission ? formatCurrency(r.commission) : '—'}</td>
                  <td className="text-end" style={{ color: '#166534' }}>{r.received ? formatCurrency(r.received) : '—'}</td>
                  <td className="text-end" style={{ fontWeight: 700, color: r.owed > 0 ? '#b45309' : '#94a3b8' }}>
                    {r.owed > 0 ? formatCurrency(r.owed) : '—'}
                    {r.state === 'guest_due' && <div style={{ fontSize: 11, color: '#991b1b', fontWeight: 600 }}>Guest owes {formatCurrency(r.balance_due)}</div>}
                  </td>
                  <td><span style={{ background: st.bg, color: st.fg, borderRadius: 6, padding: '2px 8px', fontSize: 11, fontWeight: 600, whiteSpace: 'nowrap' }}>{st.label}</span></td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {canPayout && r.state === 'owed' && r.billing_id && (
                      <button className="btn btn-sm btn-outline-success me-1" style={{ fontSize: 11 }} onClick={() => setPayoutRows([r])}>Payout</button>
                    )}
                    {entries.length > 0 && (
                      <button className="btn btn-sm btn-outline-secondary me-1" style={{ fontSize: 11 }} onClick={() => setExpanded(open ? null : r.reservation_id)}>
                        <i className={`bi bi-chevron-${open ? 'up' : 'down'}`}></i>
                      </button>
                    )}
                    {r.billing_id && (
                      <a className="btn btn-sm btn-outline-primary" style={{ fontSize: 11 }} href={`/billing/${r.billing_id}/invoice`} target="_blank" rel="noreferrer" title="Invoice">
                        <i className="bi bi-receipt"></i>
                      </a>
                    )}
                  </td>
                </tr>,
                open && (
                  <tr key={`${r.reservation_id}-x`} style={{ background: '#f8fafc' }}>
                    <td colSpan={11} style={{ padding: '8px 16px' }}>
                      {entries.map(p => (
                        <div key={p.id} className="d-flex align-items-center gap-3" style={{ fontSize: 12, padding: '2px 0' }}>
                          <span style={{ width: 90, fontWeight: 600, color: p.kind === 'payout' ? '#166534' : '#7c3aed' }}>{p.kind === 'payout' ? 'Payout' : 'Commission'}</span>
                          <span style={{ width: 90 }}>{formatDate(p.date, 'DD MMM YYYY')}</span>
                          <span style={{ width: 100, fontWeight: 600 }}>{formatCurrency(p.amount)}</span>
                          <span className="text-muted" style={{ flex: 1 }}>{p.reference ? `Ref ${p.reference} · ` : ''}{p.notes}</span>
                          {canRecord && (
                            <button className="btn btn-sm btn-link text-danger p-0" style={{ fontSize: 11 }} onClick={() => removeEntry(p, p.kind)}>Remove</button>
                          )}
                        </div>
                      ))}
                    </td>
                  </tr>
                ),
              ];
            })}
          </tbody>
        </table>
      </div>

      {payoutRows && (
        <PayoutModal rows={payoutRows} deskOnly={!canRecord} onClose={() => setPayoutRows(null)} onDone={() => { setPayoutRows(null); load(); }} />
      )}
    </div>
  );
}
