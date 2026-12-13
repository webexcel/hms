import { useState, useEffect } from 'react';
import { Modal } from 'react-bootstrap';
import toast from 'react-hot-toast';
import { useApi } from '../../../hooks/useApi';
import { formatCurrency } from '../../../utils/formatters';
import { EVENT_TYPES, PAY_METHODS, istToday, estimateTotal, sessionOf, sessionTaken } from '../banquetUtils';

const blank = (date) => ({
  customer_name: '', phone: '', company_name: '', gstin: '',
  event_date: date || '', session: '', event_type: '', expected_guests: '',
  notes: '', advance_amount: '', payment_method: 'upi', transaction_ref: '',
});

/**
 * New booking, or edit an existing one (pass `booking`). Edit changes details, date and session;
 * extras and payments are handled in the booking's detail view.
 */
export default function BanquetBookingModal({ show, onHide, config, bookings, booking, defaultDate, onSaved }) {
  const { post, put } = useApi();
  const isEdit = !!booking;
  const [form, setForm] = useState(blank(defaultDate));
  const [extras, setExtras] = useState([]); // [{name, quantity, rate}]
  const [hallRate, setHallRate] = useState(''); // '' = standard rate of the session
  const [rateReason, setRateReason] = useState('');
  const [agreed, setAgreed] = useState(''); // final amount incl. GST, optional
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!show) return;
    if (booking) {
      setForm({
        ...blank(), ...Object.fromEntries(Object.keys(blank()).map(k => [k, booking[k] ?? ''])),
        event_date: String(booking.event_date).slice(0, 10),
      });
    } else {
      setForm(blank(defaultDate));
    }
    setExtras([]); setHallRate(''); setRateReason(''); setAgreed('');
  }, [show, booking, defaultDate]);

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));
  const sess = sessionOf(config, form.session);
  const stdRate = parseFloat(sess?.rate) || 0;
  const effRate = hallRate !== '' ? parseFloat(hallRate) || 0 : stdRate;
  const negotiated = hallRate !== '' && effRate !== stdRate;
  const est = estimateTotal(config, [effRate, ...extras.map(e => (parseFloat(e.rate) || 0) * (parseInt(e.quantity) || 1))]);
  const dayBookings = (bookings || []).filter(b => String(b.event_date).slice(0, 10) === form.event_date);
  const capacity = parseInt(config?.capacity) || 0;
  const overCap = capacity > 0 && parseInt(form.expected_guests) > capacity;

  const toggleExtra = (ex) => {
    setExtras(list => list.some(e => e.name === ex.name)
      ? list.filter(e => e.name !== ex.name)
      : [...list, { name: ex.name, quantity: 1, rate: ex.rate }]);
  };
  const setExtra = (i, k, v) => setExtras(list => list.map((e, j) => (j === i ? { ...e, [k]: v } : e)));

  const save = async () => {
    if (!form.customer_name.trim()) return toast.error('Enter the customer name');
    if (!form.phone.trim()) return toast.error('Enter the contact number');
    if (!form.event_date) return toast.error('Pick the event date');
    if (!form.session) return toast.error('Pick a session');
    const agreedNum = parseFloat(agreed) || 0;
    if (agreedNum > est.total) return toast.error(`Agreed total is more than the bill ${formatCurrency(est.total)} — raise the hall rent instead`);
    const finalTotal = agreedNum > 0 ? agreedNum : est.total;
    const adv = parseFloat(form.advance_amount) || 0;
    if (!isEdit && adv > finalTotal) return toast.error(`Advance is more than the total ${formatCurrency(finalTotal)}`);
    try {
      setSaving(true);
      const body = { ...form };
      if (!isEdit && hallRate !== '') { body.hall_rate = parseFloat(hallRate); body.rate_reason = rateReason; }
      if (!isEdit && agreedNum > 0) body.agreed_total = agreedNum;
      let res;
      if (isEdit) {
        delete body.advance_amount; delete body.payment_method; delete body.transaction_ref;
        res = await put(`/banquet/${booking.id}`, body, { silent: true });
      } else {
        body.extras = extras.filter(e => parseFloat(e.rate) > 0);
        res = await post('/banquet', body, { silent: true });
      }
      toast.success(res.data?.message || 'Saved', { duration: 5000 });
      onSaved?.(res.data?.booking);
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not save the booking', { duration: 7000 });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal show={show} onHide={onHide} centered size="lg">
      <div className="modal-header" style={{ background: 'linear-gradient(135deg, #eab308 0%, #ca8a04 100%)', color: '#fff' }}>
        <h5 className="modal-title">
          <i className="bi bi-building me-2"></i>
          {isEdit ? `Edit ${booking.booking_number}` : `Book ${config?.hall_name || 'Banquet Hall'}`}
          {capacity > 0 && <small className="ms-2" style={{ opacity: 0.85 }}>· up to {capacity} guests</small>}
        </h5>
        <button type="button" className="btn-close btn-close-white" onClick={onHide}></button>
      </div>
      <div className="modal-body" style={{ padding: 20 }}>
        <div className="row g-3">
          <div className="col-md-6">
            <label className="form-label small fw-semibold">Customer Name *</label>
            <input className="form-control" value={form.customer_name} onChange={e => set('customer_name', e.target.value)} />
          </div>
          <div className="col-md-6">
            <label className="form-label small fw-semibold">Contact Number *</label>
            <input className="form-control" type="tel" value={form.phone} onChange={e => set('phone', e.target.value)} />
          </div>
          <div className="col-md-6">
            <label className="form-label small fw-semibold">Company <span className="text-muted">(optional)</span></label>
            <input className="form-control" value={form.company_name} onChange={e => set('company_name', e.target.value)} />
          </div>
          <div className="col-md-6">
            <label className="form-label small fw-semibold">Customer GSTIN <span className="text-muted">(for GST bill)</span></label>
            <input className="form-control text-uppercase" maxLength={15} value={form.gstin} onChange={e => set('gstin', e.target.value)} />
          </div>

          <div className="col-md-4">
            <label className="form-label small fw-semibold">Event Date *</label>
            <input type="date" className="form-control" min={isEdit ? undefined : istToday()} value={form.event_date} onChange={e => set('event_date', e.target.value)} />
          </div>
          <div className="col-md-4">
            <label className="form-label small fw-semibold">Event Type</label>
            <select className="form-select" value={form.event_type} onChange={e => set('event_type', e.target.value)}>
              <option value="">Select...</option>
              {EVENT_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
          </div>
          <div className="col-md-4">
            <label className="form-label small fw-semibold">Expected Guests</label>
            <input type="number" min="1" className={`form-control ${overCap ? 'is-invalid' : ''}`} value={form.expected_guests} onChange={e => set('expected_guests', e.target.value)} />
            {overCap && <div className="invalid-feedback d-block">More than the hall's {capacity}</div>}
          </div>

          <div className="col-12">
            <label className="form-label small fw-semibold d-block">Session *</label>
            <div className="d-flex flex-wrap gap-2">
              {(config?.sessions || []).map(s => {
                const taken = form.event_date ? sessionTaken(config, dayBookings, s.key, booking?.id) : null;
                const active = form.session === s.key;
                return (
                  <button key={s.key} type="button" disabled={!!taken}
                    title={taken ? `Booked: ${taken.customer_name} (${taken.booking_number})` : ''}
                    onClick={() => set('session', s.key)}
                    className="btn btn-sm text-start"
                    style={{
                      border: `2px solid ${active ? '#ca8a04' : '#e5e7eb'}`, background: active ? '#fef9c3' : taken ? '#f3f4f6' : '#fff',
                      borderRadius: 10, padding: '6px 12px', minWidth: 150, opacity: taken ? 0.6 : 1,
                    }}>
                    <div className="fw-semibold">{s.label} {taken && <span className="badge bg-secondary ms-1">Booked</span>}</div>
                    <div className="small text-muted">{s.time}</div>
                    <div className="small fw-semibold" style={{ color: '#854d0e' }}>{formatCurrency(s.rate)}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {!isEdit && (config?.extras || []).length > 0 && (
            <div className="col-12">
              <label className="form-label small fw-semibold d-block">Extras</label>
              <div className="d-flex flex-wrap gap-2 mb-2">
                {config.extras.map(ex => {
                  const on = extras.some(e => e.name === ex.name);
                  return (
                    <button key={ex.name} type="button" onClick={() => toggleExtra(ex)}
                      className={`btn btn-sm ${on ? 'btn-warning' : 'btn-outline-secondary'}`} style={{ borderRadius: 20 }}>
                      <i className={`bi ${on ? 'bi-check-lg' : 'bi-plus'} me-1`}></i>{ex.name} · {formatCurrency(ex.rate)}
                    </button>
                  );
                })}
                <button type="button" className="btn btn-sm btn-outline-primary" style={{ borderRadius: 20 }}
                  onClick={() => setExtras(l => [...l, { name: '', quantity: 1, rate: '', custom: true }])}>
                  <i className="bi bi-plus me-1"></i>Other
                </button>
              </div>
              {extras.length > 0 && (
                <table className="table table-sm mb-0">
                  <thead><tr className="small text-muted"><th>Item</th><th style={{ width: 80 }}>Qty</th><th style={{ width: 120 }}>Rate</th><th style={{ width: 110 }} className="text-end">Amount</th><th style={{ width: 30 }}></th></tr></thead>
                  <tbody>
                    {extras.map((e, i) => (
                      <tr key={i}>
                        <td><input className="form-control form-control-sm" value={e.name} placeholder="e.g. Stage setup" onChange={ev => setExtra(i, 'name', ev.target.value)} /></td>
                        <td><input type="number" min="1" className="form-control form-control-sm" value={e.quantity} onChange={ev => setExtra(i, 'quantity', ev.target.value)} /></td>
                        <td><input type="number" min="0" className="form-control form-control-sm" value={e.rate} onChange={ev => setExtra(i, 'rate', ev.target.value)} /></td>
                        <td className="text-end align-middle">{formatCurrency((parseFloat(e.rate) || 0) * (parseInt(e.quantity) || 1))}</td>
                        <td className="align-middle"><button type="button" className="btn btn-sm btn-link text-danger p-0" onClick={() => setExtras(l => l.filter((_, j) => j !== i))}><i className="bi bi-x-lg"></i></button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {!isEdit && (
            <div className="col-12">
              <div style={{ background: '#faf5ff', border: '1px solid #e9d5ff', borderRadius: 10, padding: 12 }}>
                <div className="small fw-semibold mb-1" style={{ color: '#6b21a8' }}>Hall rent (as agreed with the customer)</div>
                <div className="row g-2 align-items-center">
                  <div className="col-md-4">
                    <div className="input-group input-group-sm">
                      <span className="input-group-text">₹</span>
                      <input type="number" min="0" className="form-control" placeholder={stdRate || 'Pick a session'} value={hallRate} onChange={e => setHallRate(e.target.value)} />
                    </div>
                    <small className="text-muted">{sess ? `Standard ${formatCurrency(stdRate)}` : 'Standard rate fills in'}, before GST</small>
                  </div>
                  {negotiated && (
                    <div className="col-md-8">
                      <input className="form-control form-control-sm" placeholder="Note (optional, e.g. repeat customer)" value={rateReason} onChange={e => setRateReason(e.target.value)} />
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {!isEdit && (
            <div className="col-12">
              <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 10, padding: 12 }}>
                <div className="d-flex justify-content-between small"><span>Hall{sess ? ` (${sess.label})` : ''}</span><span>{formatCurrency(effRate)}</span></div>
                {extras.filter(e => parseFloat(e.rate) > 0).map((e, i) => (
                  <div key={i} className="d-flex justify-content-between small"><span>{e.name || 'Extra'}{parseInt(e.quantity) > 1 ? ` × ${e.quantity}` : ''}</span><span>{formatCurrency((parseFloat(e.rate) || 0) * (parseInt(e.quantity) || 1))}</span></div>
                ))}
                <div className="d-flex justify-content-between small"><span>GST ({config?.gst_rate}%)</span><span>{formatCurrency(est.gst)}</span></div>
                <hr className="my-1" />
                <div className="d-flex justify-content-between fw-bold" style={{ color: '#166534' }}><span>Total</span><span style={agreed ? { textDecoration: 'line-through', opacity: 0.6 } : {}}>{formatCurrency(est.total)}</span></div>
                <div className="d-flex justify-content-between align-items-center mt-2">
                  <span className="small" style={{ color: '#166534' }}>Agreed total incl. GST <span className="text-muted">(optional — if you settled on a round figure)</span></span>
                  <div className="input-group input-group-sm" style={{ width: 150 }}>
                    <span className="input-group-text">₹</span>
                    <input type="number" min="0" className="form-control" value={agreed} placeholder={est.total || ''} onChange={e => setAgreed(e.target.value)} />
                  </div>
                </div>
                {parseFloat(agreed) > 0 && parseFloat(agreed) < est.total && (
                  <div className="small text-end text-muted">Discount {formatCurrency(est.total - parseFloat(agreed))} shown on the bill</div>
                )}
              </div>
            </div>
          )}

          {!isEdit && (
            <div className="col-12">
              <div className="row g-2 align-items-end">
                <div className="col-md-4">
                  <label className="form-label small fw-semibold">Advance</label>
                  <div className="input-group">
                    <span className="input-group-text">₹</span>
                    <input type="number" min="0" className="form-control" value={form.advance_amount} onChange={e => set('advance_amount', e.target.value)} placeholder="0" />
                  </div>
                </div>
                <div className="col-md-4">
                  <label className="form-label small fw-semibold">Paid by</label>
                  <select className="form-select" value={form.payment_method} onChange={e => set('payment_method', e.target.value)}>
                    {PAY_METHODS.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
                  </select>
                </div>
                <div className="col-md-4">
                  <label className="form-label small fw-semibold">Reference / UTR</label>
                  <input className="form-control" value={form.transaction_ref} onChange={e => set('transaction_ref', e.target.value)} />
                </div>
              </div>
            </div>
          )}

          <div className="col-12">
            <label className="form-label small fw-semibold">Notes / Special Requests</label>
            <textarea className="form-control" rows="2" value={form.notes} onChange={e => set('notes', e.target.value)} />
          </div>
        </div>
      </div>
      <div className="modal-footer">
        <button className="btn btn-outline-secondary" onClick={onHide}>Close</button>
        <button className="btn text-white" disabled={saving} onClick={save}
          style={{ background: 'linear-gradient(135deg, #eab308 0%, #ca8a04 100%)' }}>
          {saving ? <span className="spinner-border spinner-border-sm me-1" /> : <i className="bi bi-check-lg me-1"></i>}
          {isEdit ? 'Save Changes' : 'Confirm Booking'}
        </button>
      </div>
    </Modal>
  );
}
