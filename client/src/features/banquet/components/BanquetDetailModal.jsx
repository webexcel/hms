import { useState, useEffect } from 'react';
import { Modal } from 'react-bootstrap';
import toast from 'react-hot-toast';
import { useApi } from '../../../hooks/useApi';
import { formatCurrency, formatDate, formatDateTime } from '../../../utils/formatters';
import { PAY_METHODS, STATUS_STYLE, eventLabel, sessionOf } from '../banquetUtils';

/** One banquet booking: event info, bill lines, extras, payments, invoice, done / cancel. */
export default function BanquetDetailModal({ show, onHide, bookingId, config, onChanged, onEdit }) {
  const { get, post, put, del } = useApi();
  const [bk, setBk] = useState(null);
  const [busy, setBusy] = useState(false);
  const [pay, setPay] = useState({ amount: '', payment_method: 'upi', transaction_ref: '' });
  const [extra, setExtra] = useState({ name: '', quantity: 1, rate: '' });
  const [showExtra, setShowExtra] = useState(false);
  const [editItem, setEditItem] = useState(null); // { id, rate, quantity, name }
  const [agreed, setAgreed] = useState(null); // null = closed, string while editing

  useEffect(() => {
    if (!show || !bookingId) return;
    setBk(null); setShowExtra(false); setEditItem(null); setAgreed(null);
    get(`/banquet/${bookingId}`).then(r => setBk(r.data)).catch(() => {});
  }, [show, bookingId]); // eslint-disable-line react-hooks/exhaustive-deps

  const bill = bk?.billing;
  const items = bill?.items || [];
  const payments = (bill?.payments || []).slice().sort((a, b) => new Date(a.payment_date || a.created_at) - new Date(b.payment_date || b.created_at));
  const total = parseFloat(bill?.grand_total) || 0;
  const paid = parseFloat(bill?.paid_amount) || 0;
  const due = Math.round((total - paid) * 100) / 100;
  const sess = sessionOf(config, bk?.session);
  const st = STATUS_STYLE[bk?.status] || STATUS_STYLE.booked;
  const open = bk && bk.status !== 'cancelled';

  const run = async (fn, okMsg) => {
    try {
      setBusy(true);
      const res = await fn();
      toast.success(res.data?.message || okMsg, { duration: 5000 });
      if (res.data?.booking) setBk(res.data.booking);
      onChanged?.();
      return true;
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Something went wrong', { duration: 7000 });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const collect = async () => {
    const amt = parseFloat(pay.amount) || due;
    if (!(amt > 0)) return;
    if (await run(() => post(`/banquet/${bk.id}/payments`, { ...pay, amount: amt }, { silent: true }))) {
      setPay(p => ({ ...p, amount: '', transaction_ref: '' }));
    }
  };
  const addExtra = async () => {
    if (await run(() => post(`/banquet/${bk.id}/items`, extra, { silent: true }))) {
      setExtra({ name: '', quantity: 1, rate: '' }); setShowExtra(false);
    }
  };
  const saveItem = async () => {
    if (await run(() => put(`/banquet/${bk.id}/items/${editItem.id}`, editItem, { silent: true }))) setEditItem(null);
  };
  const saveAgreed = async (amount) => {
    if (await run(() => put(`/banquet/${bk.id}/agreed-total`, { amount }, { silent: true }))) setAgreed(null);
  };
  const removeItem = (it) => {
    if (!window.confirm(`Remove "${it.description}" from the bill?`)) return;
    run(() => del(`/banquet/${bk.id}/items/${it.id}`, { silent: true }));
  };
  const setStatus = (status) => {
    let reason;
    if (status === 'cancelled') {
      reason = window.prompt(`Cancel ${bk.booking_number}? Reason:`);
      if (!reason || !reason.trim()) return;
    } else if (status === 'completed' && due > 0 && !window.confirm(`${formatCurrency(due)} is still due. Mark the event as done anyway?`)) {
      return;
    }
    run(() => put(`/banquet/${bk.id}/status`, { status, reason }, { silent: true }));
  };

  return (
    <Modal show={show} onHide={onHide} centered size="lg">
      <div className="modal-header" style={{ background: 'linear-gradient(135deg, #eab308 0%, #ca8a04 100%)', color: '#fff' }}>
        <h5 className="modal-title">
          <i className="bi bi-building me-2"></i>{bk?.booking_number || 'Banquet booking'}
          {bk && <span className="badge ms-2" style={{ background: st.bg, color: st.fg }}>{st.label}</span>}
        </h5>
        <button type="button" className="btn-close btn-close-white" onClick={onHide}></button>
      </div>
      <div className="modal-body" style={{ padding: 20 }}>
        {!bk ? <div className="text-center py-4"><span className="spinner-border" /></div> : (
          <>
            <div className="row g-2 mb-3">
              <div className="col-md-6">
                <div className="p-2 rounded" style={{ background: '#fef9c3' }}>
                  <div className="fw-bold">{formatDate(bk.event_date, 'ddd, DD MMM YYYY')}</div>
                  <div className="small">{sess?.label || bk.session}{sess?.time ? ` · ${sess.time}` : ''}</div>
                  <div className="small text-muted">{[eventLabel(bk.event_type), bk.expected_guests ? `${bk.expected_guests} guests` : null].filter(Boolean).join(' · ')}</div>
                </div>
              </div>
              <div className="col-md-6">
                <div className="p-2 rounded" style={{ background: '#f8fafc' }}>
                  <div className="fw-bold">{bk.customer_name}</div>
                  <div className="small"><i className="bi bi-telephone me-1"></i>{bk.phone}</div>
                  <div className="small text-muted">{[bk.company_name, bk.gstin ? `GSTIN ${bk.gstin}` : null].filter(Boolean).join(' · ')}</div>
                </div>
              </div>
              {bk.notes && <div className="col-12"><div className="small p-2 rounded" style={{ background: '#f8fafc', whiteSpace: 'pre-wrap' }}><i className="bi bi-sticky me-1"></i>{bk.notes}</div></div>}
              {bk.status === 'cancelled' && <div className="col-12"><div className="alert alert-secondary py-2 mb-0 small">Cancelled: {bk.cancel_reason}</div></div>}
            </div>

            {bill && (
              <>
                <table className="table table-sm align-middle mb-1">
                  <thead><tr className="small text-muted"><th>Charge</th><th className="text-center">Qty</th><th className="text-end">Rate</th><th className="text-end">Amount</th><th style={{ width: 30 }}></th></tr></thead>
                  <tbody>
                    {items.map(it => {
                      const isHall = String(it.description).startsWith('Hall Rent');
                      if (editItem?.id === it.id) {
                        return (
                          <tr key={it.id} style={{ background: '#fffbeb' }}>
                            <td>{isHall ? it.description : <input className="form-control form-control-sm" value={editItem.name} onChange={e => setEditItem({ ...editItem, name: e.target.value })} />}</td>
                            <td style={{ width: 70 }}>{isHall ? <div className="text-center">1</div> : <input type="number" min="1" className="form-control form-control-sm" value={editItem.quantity} onChange={e => setEditItem({ ...editItem, quantity: e.target.value })} />}</td>
                            <td style={{ width: 120 }}><input type="number" min="0" autoFocus className="form-control form-control-sm text-end" value={editItem.rate} onChange={e => setEditItem({ ...editItem, rate: e.target.value })} onKeyDown={e => e.key === 'Enter' && saveItem()} /></td>
                            <td className="text-end">{formatCurrency((parseFloat(editItem.rate) || 0) * (isHall ? 1 : (parseInt(editItem.quantity) || 1)))}</td>
                            <td className="text-nowrap">
                              <button className="btn btn-sm btn-link text-success p-0 me-1" title="Save" disabled={busy} onClick={saveItem}><i className="bi bi-check-lg"></i></button>
                              <button className="btn btn-sm btn-link text-secondary p-0" title="Cancel" onClick={() => setEditItem(null)}><i className="bi bi-x"></i></button>
                            </td>
                          </tr>
                        );
                      }
                      return (
                        <tr key={it.id}>
                          <td>{it.description}</td>
                          <td className="text-center">{parseFloat(it.quantity)}</td>
                          <td className="text-end">{formatCurrency(it.unit_price)}</td>
                          <td className="text-end">{formatCurrency(it.amount)}</td>
                          <td className="text-nowrap">{open && (
                            <>
                              <button className="btn btn-sm btn-link p-0 me-1" title="Change rate" disabled={busy}
                                onClick={() => setEditItem({ id: it.id, rate: parseFloat(it.unit_price), quantity: parseFloat(it.quantity), name: it.description })}>
                                <i className="bi bi-pencil"></i>
                              </button>
                              {!isHall && <button className="btn btn-sm btn-link text-danger p-0" title="Remove" disabled={busy} onClick={() => removeItem(it)}><i className="bi bi-x-lg"></i></button>}
                            </>
                          )}</td>
                        </tr>
                      );
                    })}
                    <tr className="small"><td colSpan={3} className="text-end text-muted">Subtotal</td><td className="text-end">{formatCurrency(bill.subtotal)}</td><td></td></tr>
                    {parseFloat(bill.discount_amount) > 0 && (
                      <tr className="small"><td colSpan={3} className="text-end text-muted">Discount (agreed price, before GST)</td><td className="text-end text-success">- {formatCurrency(bill.discount_amount)}</td><td></td></tr>
                    )}
                    <tr className="small"><td colSpan={3} className="text-end text-muted">GST (CGST {formatCurrency(bill.cgst_amount)} + SGST {formatCurrency(bill.sgst_amount)})</td><td className="text-end">{formatCurrency((parseFloat(bill.cgst_amount) || 0) + (parseFloat(bill.sgst_amount) || 0))}</td><td></td></tr>
                    <tr className="fw-bold"><td colSpan={3} className="text-end">Total</td><td className="text-end">{formatCurrency(total)}</td><td></td></tr>
                  </tbody>
                </table>
                {open && (agreed === null ? (
                  <div className="text-end mb-2">
                    <button className="btn btn-sm btn-link p-0" onClick={() => setAgreed(String(Math.round(total)))}>
                      <i className="bi bi-tag me-1"></i>Set agreed total
                    </button>
                    {parseFloat(bill.discount_amount) > 0 && (
                      <button className="btn btn-sm btn-link text-danger p-0 ms-3" disabled={busy} onClick={() => saveAgreed('')}>Remove discount</button>
                    )}
                  </div>
                ) : (
                  <div className="d-flex justify-content-end align-items-center gap-2 mb-2 p-2 rounded" style={{ background: '#f0fdf4' }}>
                    <span className="small">Final amount incl. GST</span>
                    <div className="input-group input-group-sm" style={{ width: 150 }}>
                      <span className="input-group-text">₹</span>
                      <input type="number" min="0" autoFocus className="form-control" value={agreed} onChange={e => setAgreed(e.target.value)} onKeyDown={e => e.key === 'Enter' && saveAgreed(agreed)} />
                    </div>
                    <button className="btn btn-sm btn-success" disabled={busy} onClick={() => saveAgreed(agreed)}>Apply</button>
                    <button className="btn btn-sm btn-link" onClick={() => setAgreed(null)}>Cancel</button>
                  </div>
                ))}
                <div className="small text-muted mb-2">Use <i className="bi bi-pencil"></i> to change a rate, or set an agreed total if the deal is a round figure. Lower than the price list becomes a discount on the bill.</div>

                {open && (showExtra ? (
                  <div className="d-flex flex-wrap gap-2 align-items-center mb-3 p-2 rounded" style={{ background: '#fffbeb' }}>
                    <select className="form-select form-select-sm" style={{ width: 190 }} value=""
                      onChange={e => { const ex = config.extras.find(x => x.name === e.target.value); if (ex) setExtra({ name: ex.name, quantity: 1, rate: ex.rate }); }}>
                      <option value="">Pick from list...</option>
                      {(config?.extras || []).map(ex => <option key={ex.name} value={ex.name}>{ex.name} ({formatCurrency(ex.rate)})</option>)}
                    </select>
                    <input className="form-control form-control-sm" style={{ width: 180 }} placeholder="Item" value={extra.name} onChange={e => setExtra({ ...extra, name: e.target.value })} />
                    <input type="number" min="1" className="form-control form-control-sm" style={{ width: 70 }} title="Qty" value={extra.quantity} onChange={e => setExtra({ ...extra, quantity: e.target.value })} />
                    <input type="number" min="0" className="form-control form-control-sm" style={{ width: 100 }} placeholder="Rate ₹" value={extra.rate} onChange={e => setExtra({ ...extra, rate: e.target.value })} />
                    <button className="btn btn-sm btn-warning" disabled={busy} onClick={addExtra}>Add</button>
                    <button className="btn btn-sm btn-link" onClick={() => setShowExtra(false)}>Cancel</button>
                  </div>
                ) : (
                  <button className="btn btn-sm btn-outline-warning mb-3" onClick={() => setShowExtra(true)}><i className="bi bi-plus me-1"></i>Add extra charge</button>
                ))}

                <h6 className="fw-semibold mt-2">Payments</h6>
                {payments.length === 0 ? <div className="small text-muted mb-2">No payment yet</div> : (
                  <table className="table table-sm mb-2">
                    <tbody>
                      {payments.map(p => (
                        <tr key={p.id} className="small">
                          <td>{formatDateTime(p.payment_date || p.created_at)}</td>
                          <td className="text-uppercase">{p.payment_method?.replace('_', ' ')}</td>
                          <td className="text-muted">{p.transaction_ref || ''}</td>
                          <td className="text-muted">{p.notes}</td>
                          <td className={`text-end fw-semibold ${p.payment_type === 'refund' ? 'text-danger' : 'text-success'}`}>{p.payment_type === 'refund' ? '-' : ''}{formatCurrency(p.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                <div className="d-flex justify-content-between p-2 rounded mb-2" style={{ background: due > 0 ? '#fef2f2' : '#f0fdf4' }}>
                  <span>Paid {formatCurrency(paid)}</span>
                  <strong className={due > 0 ? 'text-danger' : 'text-success'}>{due > 0 ? `Balance ${formatCurrency(due)}` : due < 0 ? `Extra paid ${formatCurrency(-due)}` : 'Fully paid'}</strong>
                </div>

                {open && due > 0 && (
                  <div className="d-flex flex-wrap gap-2 align-items-center p-2 rounded" style={{ background: '#eff6ff' }}>
                    <div className="input-group input-group-sm" style={{ width: 150 }}>
                      <span className="input-group-text">₹</span>
                      <input type="number" min="0" className="form-control" placeholder={due} value={pay.amount} onChange={e => setPay({ ...pay, amount: e.target.value })} />
                    </div>
                    <select className="form-select form-select-sm" style={{ width: 140 }} value={pay.payment_method} onChange={e => setPay({ ...pay, payment_method: e.target.value })}>
                      {PAY_METHODS.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
                    </select>
                    <input className="form-control form-control-sm" style={{ width: 160 }} placeholder="Reference / UTR" value={pay.transaction_ref} onChange={e => setPay({ ...pay, transaction_ref: e.target.value })} />
                    <button className="btn btn-sm btn-primary" disabled={busy} onClick={collect}><i className="bi bi-cash me-1"></i>Collect</button>
                  </div>
                )}
              </>
            )}
            <div className="small text-muted mt-3">
              Booked {formatDateTime(bk.created_at || bk.createdAt)}{bk.creator ? ` by ${bk.creator.full_name || bk.creator.username}` : ''}
            </div>
          </>
        )}
      </div>
      {bk && (
        <div className="modal-footer d-flex justify-content-between">
          <div className="d-flex gap-2">
            {bk.status === 'booked' && <button className="btn btn-sm btn-outline-danger" disabled={busy} onClick={() => setStatus('cancelled')}><i className="bi bi-x-circle me-1"></i>Cancel Booking</button>}
            {bk.status === 'completed' && <button className="btn btn-sm btn-outline-secondary" disabled={busy} onClick={() => setStatus('booked')}>Reopen</button>}
          </div>
          <div className="d-flex gap-2">
            {bill && <a className="btn btn-sm btn-outline-primary" href={`/billing/${bill.id}/invoice`} target="_blank" rel="noreferrer"><i className="bi bi-printer me-1"></i>Invoice</a>}
            {open && <button className="btn btn-sm btn-outline-secondary" onClick={() => onEdit?.(bk)}><i className="bi bi-pencil me-1"></i>Edit</button>}
            {bk.status === 'booked' && <button className="btn btn-sm btn-success" disabled={busy} onClick={() => setStatus('completed')}><i className="bi bi-check2-circle me-1"></i>Event Done</button>}
          </div>
        </div>
      )}
    </Modal>
  );
}
