import { useState } from 'react';
import { formatCurrency, formatDate } from '../../../utils/formatters';
import toast from 'react-hot-toast';
import { getOtaPayer } from '../../../utils/otaPayer';

export default function FolioDetailModal({
  showDetailModal, setShowDetailModal,
  selectedBilling, billingItems, detailLoading,
  newItem, setNewItem, handleAddItem,
  getGuestName, getStatusLabel, getTotal, getBalance,
  setPaymentData, setShowPaymentModal,
  onApplyDiscount, api, fetchBillingDetail,
}) {
  const [gstToggling, setGstToggling] = useState(false);
  // Agoda etc. collect from the guest and pay the hotel later
  const otaPayer = getOtaPayer(selectedBilling?.reservation?.source, selectedBilling?.reservation?.ota_payment);
  const otaDue = !!(otaPayer && parseFloat(selectedBilling?.balance_due) > 0);

  const handleToggleGst = async () => {
    if (!selectedBilling) return;
    setGstToggling(true);
    try {
      const res = await api.post(`/billing/${selectedBilling.id}/toggle-gst`);
      toast.success(res.data.message);
      if (fetchBillingDetail) fetchBillingDetail(selectedBilling);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to update GST mark');
    } finally {
      setGstToggling(false);
    }
  };

  if (!showDetailModal) return null;

  return (
    <div className="modal fade show bl-modal" style={{ display: 'block', backgroundColor: 'rgba(0,0,0,0.5)' }} onClick={(e) => { if (e.target === e.currentTarget) setShowDetailModal(false); }}>
      <div className="modal-dialog modal-xl">
        <div className="modal-content" style={{ borderRadius: '16px', border: 'none', overflow: 'hidden' }}>
          <div className="modal-header blue" style={{ background: 'linear-gradient(135deg, #3b82f6 0%, #2563eb 100%)', color: '#fff', padding: '20px 24px', borderBottom: 'none' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <h5 className="modal-title" style={{ fontWeight: 600, fontSize: '18px', margin: 0 }}>
                <i className="bi bi-folder2-open me-2"></i>
                {selectedBilling ? `Folio #${selectedBilling.invoice_number || selectedBilling.id}` : 'Folio Details'}
              </h5>
              {selectedBilling && (
                <>
                  <span style={{ background: 'rgba(255,255,255,0.2)', color: '#fff', padding: '4px 12px', borderRadius: '20px', fontSize: '12px', fontWeight: 600 }}>
                    {getStatusLabel(selectedBilling.payment_status || selectedBilling.status)}
                  </span>
                  {selectedBilling.gst_bill_number && (
                    <span style={{ background: 'rgba(16,185,129,0.3)', color: '#fff', padding: '4px 12px', borderRadius: '20px', fontSize: '12px', fontWeight: 600 }}>
                      <i className="bi bi-receipt me-1"></i>GST
                    </span>
                  )}
                </>
              )}
            </div>
            <button type="button" className="btn-close btn-close-white" onClick={() => setShowDetailModal(false)}></button>
          </div>
          <div className="modal-body" style={{ padding: '24px' }}>
            {otaDue && !detailLoading && (
              <div style={{ background: '#f5f3ff', border: '1px solid #c4b5fd', borderRadius: 10, padding: '10px 14px', marginBottom: 16, color: '#5b21b6', fontSize: 13 }}>
                <i className="bi bi-building-check me-2" style={{ color: '#6d28d9' }}></i>
                <strong>Yet to pay from {otaPayer}: {formatCurrency(parseFloat(selectedBilling.balance_due))}</strong>
                {' '}— {otaPayer} booking, don't collect this from the guest. When {otaPayer} pays, use Record Payment → "Paid by OTA".
              </div>
            )}
            {detailLoading ? (
              <div className="text-center py-5">
                <div className="spinner-border text-primary" role="status">
                  <span className="visually-hidden">Loading...</span>
                </div>
              </div>
            ) : selectedBilling ? (
              <div className="row">
                {/* Guest & Stay Info */}
                <div className="col-md-4">
                  <GuestInfoPanel selectedBilling={selectedBilling} getGuestName={getGuestName} />
                  <PaymentSummaryPanel
                    selectedBilling={selectedBilling}
                    billingItems={billingItems}
                    getTotal={getTotal}
                    getBalance={getBalance}
                  />
                  <DiscountPanel
                    selectedBilling={selectedBilling}
                    billingItems={billingItems}
                    onApplyDiscount={onApplyDiscount}
                  />
                </div>

                {/* Charges Breakdown */}
                <div className="col-md-8">
                  <ChargesBreakdown
                    billingItems={billingItems}
                    newItem={newItem}
                    setNewItem={setNewItem}
                    handleAddItem={handleAddItem}
                    selectedBilling={selectedBilling}
                    api={api}
                    fetchBillingDetail={fetchBillingDetail}
                  />
                  <PaymentHistory payments={selectedBilling?.payments || []} api={api} fetchBillingDetail={fetchBillingDetail} selectedBilling={selectedBilling} />
                </div>
              </div>
            ) : null}
          </div>
          <div className="modal-footer" style={{ padding: '16px 24px', borderTop: '1px solid #f0f0f0' }}>
            <div className="d-flex gap-2 flex-wrap">
              <button
                className="btn btn-outline-primary"
                onClick={() => window.open(`/billing/${selectedBilling?.id}/invoice`, '_blank')}
              >
                <i className="bi bi-file-earmark-text me-1"></i>Invoice
              </button>
              <button
                className={`btn ${selectedBilling?.gst_bill_number ? 'btn-success' : 'btn-outline-secondary'}`}
                onClick={handleToggleGst}
                disabled={gstToggling}
              >
                {gstToggling ? (
                  <span className="spinner-border spinner-border-sm"></span>
                ) : selectedBilling?.gst_bill_number ? (
                  <><i className="bi bi-check-circle me-1"></i>GST</>
                ) : (
                  <><i className="bi bi-receipt me-1"></i>Mark GST</>
                )}
              </button>
              {selectedBilling?.reservation_id && (
                <>
                  <button className="btn btn-outline-success" onClick={async () => {
                    try {
                      const res = await api.get(`/reservations/${selectedBilling.reservation_id}/check-in-summary`, { responseType: 'blob', silent: true });
                      const url = URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
                      window.open(url, '_blank');
                    } catch { toast.error('Failed to generate check-in summary'); }
                  }}>
                    <i className="bi bi-box-arrow-in-right me-1"></i>Check-in Card
                  </button>
                  <button className="btn btn-outline-warning" onClick={async () => {
                    try {
                      const res = await api.get(`/reservations/${selectedBilling.reservation_id}/check-out-summary`, { responseType: 'blob', silent: true });
                      const url = URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
                      window.open(url, '_blank');
                    } catch { toast.error('Failed to generate check-out summary'); }
                  }}>
                    <i className="bi bi-box-arrow-right me-1"></i>Checkout Summary
                  </button>
                </>
              )}
            </div>
            <div className="d-flex gap-2 ms-auto">
              <button className="btn btn-light" onClick={() => setShowDetailModal(false)}>Close</button>
              {(selectedBilling?.payment_status || selectedBilling?.status) !== 'paid' && parseFloat(selectedBilling?.balance_due) > 0 && (
                <button
                  className="btn btn-success"
                  onClick={() => {
                    setPaymentData({ amount: String(Math.round(parseFloat(selectedBilling?.balance_due) || 0)), payment_method: otaDue ? 'ota_collected' : 'upi', payment_type: 'payment', transaction_ref: '' });
                    setShowDetailModal(false);
                    setShowPaymentModal(true);
                  }}
                >
                  <i className="bi bi-credit-card me-1"></i>Record Payment
                </button>
              )}
              {!otaDue && selectedBilling?.reservation?.status === 'checked_in' && parseFloat(selectedBilling?.balance_due) > 0 && (
                <button
                  className="btn btn-warning"
                  onClick={() => {
                    setPaymentData({
                      amount: String(Math.round(parseFloat(selectedBilling?.balance_due) || 0)),
                      payment_method: 'upi', payment_type: 'payment', transaction_ref: '',
                      _checkoutAfter: true,
                    });
                    setShowDetailModal(false);
                    setShowPaymentModal(true);
                  }}
                  title="Record payment and check out guest"
                >
                  <i className="bi bi-box-arrow-right me-1"></i>Pay & Checkout
                </button>
              )}
              {selectedBilling?.reservation?.status === 'checked_in' && (parseFloat(selectedBilling?.balance_due) <= 0 || otaDue) && (
                <button
                  className="btn btn-warning"
                  onClick={async () => {
                    if (!window.confirm(`Check out guest from Room ${selectedBilling.reservation?.room?.room_number || ''}?`)) return;
                    try {
                      await api.put(`/reservations/${selectedBilling.reservation_id}/check-out`);
                      toast.success('Checked out successfully');
                      setShowDetailModal(false);
                      if (fetchBillingDetail) fetchBillingDetail(selectedBilling);
                    } catch (err) {
                      toast.error(err.response?.data?.message || 'Checkout failed');
                    }
                  }}
                >
                  <i className="bi bi-box-arrow-right me-1"></i>Checkout
                </button>
              )}
              {selectedBilling && parseFloat(selectedBilling?.balance_due) < 0 && (
                <button
                  className="btn btn-danger"
                  onClick={() => {
                    const refundable = Math.abs(parseFloat(selectedBilling?.balance_due) || 0);
                    setPaymentData({ amount: refundable > 0 ? String(Math.round(refundable)) : '', payment_method: 'cash', payment_type: 'refund', transaction_ref: '' });
                    setShowDetailModal(false);
                    setShowPaymentModal(true);
                  }}
                >
                  <i className="bi bi-arrow-counterclockwise me-1"></i>Process Refund
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Guest Info Panel ───

function GuestInfoPanel({ selectedBilling, getGuestName }) {
  return (
    <div style={{ background: '#f8fafc', borderRadius: '12px', padding: '20px', marginBottom: '16px' }}>
      <h6><i className="bi bi-person me-2"></i>Guest Information</h6>
      <div style={{ marginTop: '12px' }}>
        <h5 style={{ fontWeight: 600, marginBottom: '8px' }}>{getGuestName(selectedBilling)}</h5>
        <p className="text-muted mb-1" style={{ fontSize: '13px' }}>
          <i className="bi bi-door-open me-1"></i> Room {selectedBilling.room_number || '-'}
        </p>
      </div>
    </div>
  );
}

// ─── OM Discount Panel ───

function DiscountPanel({ selectedBilling, billingItems, onApplyDiscount }) {
  const [showDiscount, setShowDiscount] = useState(false);
  const [discountType, setDiscountType] = useState('amount');
  const [discountValue, setDiscountValue] = useState('');
  const [discountReason, setDiscountReason] = useState('');
  const [applying, setApplying] = useState(false);

  const hasDiscount = parseFloat(selectedBilling?.discount_amount) > 0;

  // Discount is on the overall bill — what the guest pays now (incl. GST), in whole rupees
  const currentTotal = parseFloat(selectedBilling?.grand_total) || 0;
  const v = Number(discountValue) || 0;
  const offAmount = v > 0
    ? Math.min(Math.floor(currentTotal), Math.round(discountType === 'percent' ? currentTotal * Math.min(100, v) / 100 : v))
    : 0;

  const handleApply = async () => {
    if (!discountValue || Number(discountValue) <= 0) return;
    if (currentTotal <= 0) {
      toast.error('Nothing left on this bill to discount');
      return;
    }
    if (discountType === 'amount' && Number(discountValue) > currentTotal) {
      toast.error(`Max discount is ${formatCurrency(currentTotal)} (the full bill)`);
      return;
    }
    if (discountType === 'percent' && Number(discountValue) > 100) {
      toast.error('Max discount is 100%');
      return;
    }
    setApplying(true);
    try {
      await onApplyDiscount(selectedBilling.id, {
        discount_type: discountType,
        discount_value: discountValue,
        discount_reason: discountReason,
      });
      setShowDiscount(false);
      setDiscountValue('');
      setDiscountReason('');
    } finally {
      setApplying(false);
    }
  };

  const handleRemove = async () => {
    setApplying(true);
    try {
      await onApplyDiscount(selectedBilling.id, {
        discount_type: 'amount',
        discount_value: 0,
        discount_reason: '',
      });
      setShowDiscount(false);
      setDiscountValue('');
      setDiscountReason('');
    } finally {
      setApplying(false);
    }
  };

  return (
    <div style={{ background: 'linear-gradient(135deg, #f5f3ff 0%, #ede9fe 100%)', border: '1px solid #c4b5fd', borderRadius: 12, padding: 16, marginTop: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: showDiscount ? 12 : 0 }}>
        <label style={{ fontSize: 14, fontWeight: 600, color: '#6d28d9', display: 'flex', alignItems: 'center', gap: 8 }}>
          <i className="bi bi-percent"></i> OM Discount
        </label>
        <div className="form-check form-switch">
          <input className="form-check-input" type="checkbox" style={{ width: 40, height: 20 }}
            checked={showDiscount}
            onChange={e => setShowDiscount(e.target.checked)}
          />
        </div>
      </div>

      {/* Show existing discount info */}
      {hasDiscount && !showDiscount && (
        <div style={{ marginTop: 8, padding: '8px 12px', background: '#fff', borderRadius: 8, border: '1px solid #ddd6fe' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 13, color: '#6d28d9', fontWeight: 600 }}>
              <i className="bi bi-tag me-1"></i>
              {formatCurrency(parseFloat(selectedBilling.discount_amount))} discount applied
            </span>
            <button className="btn btn-sm" style={{ fontSize: 11, color: '#dc2626', padding: '2px 8px' }}
              onClick={handleRemove} disabled={applying}>
              <i className="bi bi-x-lg me-1"></i>Remove
            </button>
          </div>
          {selectedBilling.notes && (
            <div style={{ fontSize: 11, color: '#7c3aed', marginTop: 4 }}>{selectedBilling.notes}</div>
          )}
        </div>
      )}

      {showDiscount && (
        <>
          <div className="row g-2">
            <div className="col-md-6">
              <select className="form-select form-select-sm" value={discountType}
                onChange={e => setDiscountType(e.target.value)} style={{ borderRadius: 8 }}>
                <option value="amount">Fixed Amount (Rs)</option>
                <option value="percent">Percentage (%)</option>
              </select>
            </div>
            <div className="col-md-6">
              <input type="number" className="form-control form-control-sm"
                value={discountValue} onChange={e => setDiscountValue(e.target.value)}
                min="0" max={discountType === 'percent' ? 100 : Math.floor(currentTotal)}
                placeholder={discountType === 'percent' ? 'Max 100%' : `Max ${Math.floor(currentTotal)}`}
                style={{ borderRadius: 8 }} />
            </div>
          </div>
          <div className="mt-2">
            <select className="form-select form-select-sm" value={discountReason}
              onChange={e => setDiscountReason(e.target.value)} style={{ borderRadius: 8 }}>
              <option value="">Select reason...</option>
              <option value="OM Instruction">OM Instruction</option>
              <option value="Guest Complaint">Guest Complaint</option>
              <option value="Repeat Guest">Repeat Guest</option>
              <option value="Corporate Rate">Corporate Rate</option>
              <option value="Long Stay">Long Stay</option>
              <option value="Complimentary">Complimentary</option>
              <option value="Service Issue">Service Issue</option>
              <option value="Other">Other</option>
            </select>
          </div>
          <button type="button" className="btn btn-sm w-100 mt-2"
            style={{ background: '#7c3aed', color: '#fff', borderRadius: 8, fontWeight: 600 }}
            onClick={handleApply} disabled={applying || !discountValue || currentTotal <= 0}>
            {applying ? (
              <><span className="spinner-border spinner-border-sm me-2"></span>Applying...</>
            ) : (
              <><i className="bi bi-check-lg me-1"></i>Apply Discount</>
            )}
          </button>
          {offAmount > 0 && (
            <div style={{ marginTop: 8, padding: '6px 10px', background: '#fff', borderRadius: 8, border: '1px solid #ddd6fe', fontSize: 12, display: 'flex', justifyContent: 'space-between' }}>
              <span style={{ color: '#6d28d9' }}>{formatCurrency(currentTotal)} − {formatCurrency(offAmount)}</span>
              <strong style={{ color: '#1e1b4b' }}>New total: {formatCurrency(currentTotal - offAmount)}</strong>
            </div>
          )}
          <small style={{ color: '#7c3aed', fontSize: 11, marginTop: 8, display: 'block' }}>
            <i className="bi bi-info-circle me-1"></i>
            Discount on the overall bill (incl. GST){hasDiscount ? ' — added to the discount already given' : ''}. Max {formatCurrency(currentTotal)}.
          </small>
        </>
      )}
    </div>
  );
}

// ─── Payment Summary Panel ───

function PaymentSummaryPanel({ selectedBilling, billingItems, getTotal, getBalance }) {
  const summaryOtaPayer = getOtaPayer(selectedBilling?.reservation?.source, selectedBilling?.reservation?.ota_payment);
  const roomItems = billingItems.filter(i => i.item_type === 'room_charge');
  const restItems = billingItems.filter(i => i.item_type === 'restaurant');
  const otherItems = billingItems.filter(i => i.item_type !== 'room_charge' && i.item_type !== 'restaurant');
  const roomTotal = roomItems.reduce((s, i) => s + (parseFloat(i.amount) || 0), 0);
  const restTotal = restItems.reduce((s, i) => s + (parseFloat(i.amount) || 0), 0);
  const otherTotal = otherItems.reduce((s, i) => s + (parseFloat(i.amount) || 0), 0);
  const roomGstPct = roomItems[0] ? (parseFloat(roomItems[0].gst_rate) || 5) : 5;
  const roomGst = roomTotal * roomGstPct / 100;
  const restGst = restTotal * 0.05;
  const otherGst = otherItems.reduce((s, i) => s + ((parseFloat(i.amount) || 0) * (parseFloat(i.gst_rate) || 0) / 100), 0);
  const balance = getBalance(selectedBilling);

  return (
    <div style={{ background: '#f8fafc', borderRadius: '12px', padding: '20px' }}>
      <h6><i className="bi bi-credit-card me-2"></i>Payment Summary</h6>
      <div style={{ marginTop: '12px' }}>
        {/* Room Charges */}
        {roomTotal > 0 && (
          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid #f0f0f0' }}>
            <span className="text-muted"><i className="bi bi-door-open me-1"></i>Room Charges</span>
            <span style={{ fontWeight: 600 }}>{formatCurrency(roomTotal)}</span>
          </div>
        )}

        {/* Restaurant Charges */}
        {restTotal > 0 && (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid #f0f0f0', color: '#9a3412' }}>
              <span><i className="bi bi-cup-hot me-1"></i>Restaurant Charges</span>
              <span style={{ fontWeight: 600 }}>{formatCurrency(restTotal)}</span>
            </div>
            {restItems.map((item, idx) => (
              <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0 4px 20px', fontSize: '12px', color: '#92400e' }}>
                <span><i className="bi bi-cup-hot me-1" style={{ fontSize: 10 }}></i>{item.description}{item.date && <span style={{ color: '#a16207', marginLeft: 4 }}>({item.date})</span>}</span>
                <span>{formatCurrency(parseFloat(item.amount) || 0)}</span>
              </div>
            ))}
          </>
        )}

        {/* Other Charges */}
        {otherTotal > 0 && (
          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid #f0f0f0' }}>
            <span className="text-muted"><i className="bi bi-tag me-1"></i>Other Charges</span>
            <span style={{ fontWeight: 600 }}>{formatCurrency(otherTotal)}</span>
          </div>
        )}

        {/* Subtotal */}
        <div style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid #f0f0f0' }}>
          <span className="text-muted">Subtotal</span>
          <span style={{ fontWeight: 600 }}>{formatCurrency(parseFloat(selectedBilling.subtotal) || 0)}</span>
        </div>

        {/* GST Breakdown */}
        {roomGst > 0 && (
          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid #f0f0f0', fontSize: '13px' }}>
            <span className="text-muted">CGST (Room {roomGstPct / 2}%)</span>
            <span style={{ fontWeight: 500 }}>{formatCurrency(roomGst / 2)}</span>
          </div>
        )}
        {roomGst > 0 && (
          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid #f0f0f0', fontSize: '13px' }}>
            <span className="text-muted">SGST (Room {roomGstPct / 2}%)</span>
            <span style={{ fontWeight: 500 }}>{formatCurrency(roomGst / 2)}</span>
          </div>
        )}
        {restGst > 0 && (
          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid #f0f0f0', fontSize: '13px', color: '#9a3412' }}>
            <span>GST (Restaurant 5%)</span>
            <span style={{ fontWeight: 500 }}>{formatCurrency(restGst)}</span>
          </div>
        )}
        {otherGst > 0 && (
          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid #f0f0f0', fontSize: '13px' }}>
            <span className="text-muted">GST (Other)</span>
            <span style={{ fontWeight: 500 }}>{formatCurrency(otherGst)}</span>
          </div>
        )}

        {/* Discount */}
        {parseFloat(selectedBilling.discount_amount) > 0 && (
          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid #f0f0f0', fontSize: '13px', color: '#8b5cf6' }}>
            <span><i className="bi bi-tag me-1"></i>OM Discount</span>
            <span style={{ fontWeight: 500 }}>- {formatCurrency(parseFloat(selectedBilling.discount_amount))}</span>
          </div>
        )}

        {/* Grand Total */}
        <div style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 0', borderBottom: '2px solid #e2e8f0', background: '#f0fdf4', margin: '4px -20px', paddingLeft: 20, paddingRight: 20 }}>
          <span style={{ fontWeight: 700 }}>Grand Total</span>
          <span style={{ fontWeight: 700 }}>{formatCurrency(getTotal(selectedBilling))}</span>
        </div>

        {/* Paid */}
        {parseFloat(selectedBilling.paid_amount) > 0 && (
          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid #f0f0f0', color: '#10b981' }}>
            <span>Paid Amount</span>
            <span style={{ fontWeight: 600 }}>- {formatCurrency(selectedBilling.paid_amount)}</span>
          </div>
        )}

        {/* Balance Due */}
        <div style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 0', fontWeight: 700, background: balance > 0 ? '#fef2f2' : '#f0fdf4', margin: '4px -20px', paddingLeft: 20, paddingRight: 20, borderRadius: '0 0 8px 8px' }}>
          <span>{balance < 0 ? 'Refundable Amount' : (summaryOtaPayer && balance > 0) ? `Yet to pay from ${summaryOtaPayer}` : 'Balance Due'}</span>
          <span style={{ color: (summaryOtaPayer && balance > 0) ? '#6d28d9' : balance > 0 ? '#dc2626' : '#16a34a' }}>
            {formatCurrency(Math.abs(balance))}
          </span>
        </div>
      </div>
    </div>
  );
}

// ─── Charges Breakdown Table ───

function ChargesBreakdown({ billingItems, newItem, setNewItem, handleAddItem, selectedBilling, api, fetchBillingDetail }) {
  const [editingId, setEditingId] = useState(null);
  const [editAmount, setEditAmount] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const startEditItem = (item) => {
    setEditingId(item.id);
    const unit = parseFloat(item.unit_price);
    const qty = parseInt(item.quantity) || 1;
    setEditAmount(String(!isNaN(unit) && unit > 0 ? unit : (parseFloat(item.amount) || 0) / qty));
  };

  const saveItemEdit = async (item) => {
    const val = parseFloat(editAmount);
    if (isNaN(val) || val < 0) {
      toast.error('Enter a valid amount');
      return;
    }
    setSavingEdit(true);
    try {
      await api.put(`/billing/${selectedBilling.id}/items/${item.id}`, { amount: val });
      toast.success('Amount updated');
      setEditingId(null);
      if (fetchBillingDetail) fetchBillingDetail(selectedBilling);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to update amount');
    } finally {
      setSavingEdit(false);
    }
  };

  return (
    <div style={{ background: '#f8fafc', borderRadius: '12px', padding: '20px', marginBottom: '16px' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px' }}>
        <h6 style={{ margin: 0 }}><i className="bi bi-list-check me-2"></i>Charges Breakdown</h6>
      </div>
      <div className="table-responsive">
        <table className="table table-sm" style={{ fontSize: '13px' }}>
          <thead>
            <tr>
              <th>Description</th>
              <th className="text-center">Qty</th>
              <th className="text-end">Rate</th>
              <th className="text-end">Amount</th>
              <th className="text-center">GST %</th>
              <th className="text-end">GST</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {billingItems.length === 0 ? (
              <tr>
                <td colSpan={7} className="text-center text-muted py-3">No items</td>
              </tr>
            ) : (
              <>
                {billingItems.map((item, idx) => {
                  const amt = parseFloat(item.amount) || 0;
                  const gstPct = parseFloat(item.gst_rate) || 0;
                  const qty = parseInt(item.quantity) || 1;
                  const unit = parseFloat(item.unit_price) || (amt / qty);
                  const isEditing = editingId === item.id;
                  const previewUnit = parseFloat(editAmount) || 0;
                  const previewAmt = isEditing ? previewUnit * qty : amt;
                  const gstAmt = previewAmt * gstPct / 100;
                  return (
                    <tr key={item.id || idx}>
                      <td>
                        <span style={{ fontSize: '11px', fontWeight: 600, color: item.item_type === 'restaurant' ? '#9a3412' : item.item_type === 'room_charge' ? '#1e40af' : '#334155', background: item.item_type === 'restaurant' ? '#fff7ed' : item.item_type === 'room_charge' ? '#eff6ff' : '#f8fafc', padding: '1px 6px', borderRadius: 4, marginRight: 6 }}>
                          {item.item_type === 'room_charge' ? 'ROOM' : item.item_type === 'restaurant' ? 'F&B' : (item.item_type || 'OTHER').toUpperCase()}
                        </span>
                        {item.description}
                        {item.hsn_code && <span style={{ fontSize: '10px', color: '#94a3b8', marginLeft: 4 }}>HSN: {item.hsn_code}</span>}
                      </td>
                      <td className="text-center">{qty}</td>
                      <td className="text-end">
                        {isEditing ? (() => {
                          const gstDivisor = 1 + (gstPct / 100);
                          const inclVal = parseFloat(editAmount) ? Math.round(parseFloat(editAmount) * gstDivisor * 100) / 100 : '';
                          return (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, alignItems: 'flex-end' }}>
                              <input type="number" className="form-control form-control-sm text-end"
                                style={{ fontSize: 12, padding: '2px 6px', maxWidth: 110 }}
                                value={editAmount} onChange={e => setEditAmount(e.target.value)}
                                autoFocus min="0" step="0.01" title="Base rate (excl GST)" placeholder="Base" />
                              <input type="number" className="form-control form-control-sm text-end"
                                style={{ fontSize: 11, padding: '2px 6px', maxWidth: 110, background: '#fef3c7', color: '#92400e', fontWeight: 600 }}
                                value={inclVal}
                                onChange={e => {
                                  const inc = parseFloat(e.target.value);
                                  if (isNaN(inc)) { setEditAmount(''); return; }
                                  const base = gstDivisor > 0 ? inc / gstDivisor : inc;
                                  setEditAmount(String(Math.round(base * 100) / 100));
                                }}
                                min="0" step="0.01" title={`Final price (incl ${gstPct}% GST) — base auto-calculated`} placeholder="Incl GST" />
                            </div>
                          );
                        })() : formatCurrency(unit)}
                      </td>
                      <td className="text-end">{formatCurrency(previewAmt)}</td>
                      <td className="text-center">{gstPct}%</td>
                      <td className="text-end">{formatCurrency(gstAmt)}</td>
                      <td className="text-end">
                        {isEditing ? (
                          <div className="d-flex gap-1 justify-content-end">
                            <button className="btn btn-sm btn-success" style={{ fontSize: 10, padding: '2px 6px' }}
                              onClick={() => saveItemEdit(item)} disabled={savingEdit} title="Save">
                              <i className="bi bi-check-lg"></i>
                            </button>
                            <button className="btn btn-sm btn-secondary" style={{ fontSize: 10, padding: '2px 6px' }}
                              onClick={() => setEditingId(null)} disabled={savingEdit} title="Cancel">
                              <i className="bi bi-x-lg"></i>
                            </button>
                          </div>
                        ) : (
                          <button className="btn btn-sm btn-outline-secondary" style={{ fontSize: 10, padding: '2px 6px' }}
                            title="Edit amount" onClick={() => startEditItem(item)}>
                            <i className="bi bi-pencil"></i>
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
                <tr style={{ background: '#f0f9ff', fontWeight: 600 }}>
                  <td colSpan={3} className="text-end">Total</td>
                  <td className="text-end">{formatCurrency(billingItems.reduce((s, i) => s + (parseFloat(i.amount) || 0), 0))}</td>
                  <td></td>
                  <td className="text-end">{formatCurrency(billingItems.reduce((s, i) => s + ((parseFloat(i.amount) || 0) * (parseFloat(i.gst_rate) || 0) / 100), 0))}</td>
                  <td></td>
                </tr>
              </>
            )}
          </tbody>
        </table>
      </div>

      {/* Add Item */}
      <div style={{ marginTop: '16px', paddingTop: '16px', borderTop: '1px solid #e2e8f0' }}>
        <h6 className="section-title" style={{ fontSize: '14px', fontWeight: 600, marginBottom: '12px' }}>
          <i className="bi bi-plus-circle me-2"></i>Add Item
        </h6>
        <div className="row g-2 align-items-end">
          <div className="col-md-5">
            <input
              type="text"
              className="form-control"
              placeholder="Description"
              value={newItem.description}
              onChange={(e) => setNewItem((p) => ({ ...p, description: e.target.value }))}
              style={{ borderRadius: '10px', border: '1px solid #e2e8f0' }}
            />
          </div>
          <div className="col-md-2">
            <input
              type="number"
              className="form-control"
              placeholder="Qty"
              value={newItem.quantity}
              onChange={(e) => setNewItem((p) => ({ ...p, quantity: e.target.value }))}
              style={{ borderRadius: '10px', border: '1px solid #e2e8f0' }}
            />
          </div>
          <div className="col-md-3">
            <input
              type="number"
              className="form-control"
              placeholder="Rate (each)"
              title="Price of ONE unit; the line total is Qty × Rate"
              value={newItem.amount}
              onChange={(e) => setNewItem((p) => ({ ...p, amount: e.target.value }))}
              style={{ borderRadius: '10px', border: '1px solid #e2e8f0' }}
            />
          </div>
          <div className="col-md-2">
            <button className="btn btn-primary w-100" onClick={handleAddItem} style={{ borderRadius: '10px' }}>
              <i className="bi bi-plus me-1"></i>Add
            </button>
          </div>
        </div>
        {parseFloat(newItem.amount) > 0 && (
          <div style={{ fontSize: 12, marginTop: 6, color: (parseInt(newItem.quantity) || 1) > 1 ? '#b45309' : '#64748b' }}>
            Line total: {parseInt(newItem.quantity) || 1} × {formatCurrency(parseFloat(newItem.amount))} = <strong>{formatCurrency((parseInt(newItem.quantity) || 1) * parseFloat(newItem.amount))}</strong> + GST
            {(parseInt(newItem.quantity) || 1) > 1 && ' — enter the price of ONE item, not the total'}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Payment History ───

function PaymentHistory({ payments, api, fetchBillingDetail, selectedBilling }) {
  const [editingId, setEditingId] = useState(null);
  const [editMethod, setEditMethod] = useState('cash');
  const [editRef, setEditRef] = useState('');
  const [editAmount, setEditAmount] = useState('');
  const [saving, setSaving] = useState(false);

  if (!payments || payments.length === 0) {
    return (
      <div style={{ background: '#f8fafc', borderRadius: 12, padding: 20 }}>
        <h6><i className="bi bi-clock-history me-2"></i>Payment History</h6>
        <div style={{ textAlign: 'center', color: '#94a3b8', fontSize: 13, padding: 16 }}>
          No payments recorded yet
        </div>
      </div>
    );
  }

  const totalPayments = payments.filter(p => p.payment_type !== 'refund').reduce((s, p) => s + (parseFloat(p.amount) || 0), 0);
  const totalRefunds = payments.filter(p => p.payment_type === 'refund').reduce((s, p) => s + (parseFloat(p.amount) || 0), 0);

  const startEdit = (p) => {
    setEditingId(p.id);
    setEditMethod(p.payment_method || 'cash');
    setEditRef(p.transaction_ref || p.reference_number || '');
    setEditAmount(String(parseFloat(p.amount) || 0));
  };

  const deletePayment = async (paymentId) => {
    if (!window.confirm('Delete this payment? Billing totals will be recalculated.')) return;
    setSaving(true);
    try {
      await api.del(`/billing/payments/${paymentId}`);
      toast.success('Payment deleted');
      if (fetchBillingDetail && selectedBilling) fetchBillingDetail(selectedBilling);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to delete payment');
    } finally {
      setSaving(false);
    }
  };

  const saveEdit = async (paymentId) => {
    const amt = parseFloat(editAmount);
    if (isNaN(amt) || amt < 0) {
      toast.error('Enter a valid amount');
      return;
    }
    setSaving(true);
    try {
      await api.put(`/billing/payments/${paymentId}`, { payment_method: editMethod, transaction_ref: editRef, amount: amt });
      toast.success('Payment updated');
      setEditingId(null);
      if (fetchBillingDetail && selectedBilling) fetchBillingDetail(selectedBilling);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to update payment');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ background: '#f8fafc', borderRadius: 12, padding: 20 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <h6 style={{ margin: 0 }}><i className="bi bi-clock-history me-2"></i>Payment History ({payments.length})</h6>
        <div style={{ display: 'flex', gap: 12, fontSize: 12 }}>
          {totalPayments > 0 && <span style={{ color: '#16a34a', fontWeight: 600 }}>Paid: {formatCurrency(totalPayments)}</span>}
          {totalRefunds > 0 && <span style={{ color: '#dc2626', fontWeight: 600 }}>Refunded: {formatCurrency(totalRefunds)}</span>}
        </div>
      </div>
      <div className="table-responsive">
        <table className="table table-sm" style={{ fontSize: 13 }}>
          <thead>
            <tr>
              <th>Date & Time</th>
              <th>Type</th>
              <th>Method</th>
              <th>Reference</th>
              <th className="text-end">Amount</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {payments.map((p, i) => {
              const isRefund = p.payment_type === 'refund';
              const isEditing = editingId === p.id;
              return (
                <tr key={p.id || i} style={{ background: isRefund ? '#fef2f2' : 'transparent' }}>
                  <td>{formatDate(p.payment_date || p.created_at || p.createdAt, 'DD MMM YYYY hh:mm A')}</td>
                  <td>
                    <span style={{
                      fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 10,
                      background: isRefund ? '#fecaca' : '#dcfce7',
                      color: isRefund ? '#991b1b' : '#166534',
                    }}>
                      {isRefund ? 'REFUND' : 'PAYMENT'}
                    </span>
                  </td>
                  <td style={{ textTransform: 'uppercase', fontSize: 11, fontWeight: 600 }}>
                    {isEditing ? (
                      <select className="form-select form-select-sm" style={{ fontSize: 11, padding: '2px 6px' }}
                        value={editMethod} onChange={e => setEditMethod(e.target.value)}>
                        <option value="cash">Cash</option>
                        <option value="card">Card</option>
                        <option value="upi">UPI</option>
                        <option value="bank_transfer">Bank Transfer</option>
                      </select>
                    ) : (p.payment_method || 'cash').replace('_', ' ')}
                  </td>
                  <td style={{ fontSize: 12, color: '#64748b' }}>
                    {isEditing ? (
                      <input type="text" className="form-control form-control-sm" style={{ fontSize: 11 }}
                        value={editRef} onChange={e => setEditRef(e.target.value)} placeholder="Ref" />
                    ) : (p.transaction_ref || p.reference_number || '—')}
                  </td>
                  <td className="text-end" style={{ fontWeight: 600, color: isRefund ? '#dc2626' : '#16a34a' }}>
                    {isEditing ? (
                      <input type="number" className="form-control form-control-sm text-end"
                        style={{ fontSize: 11, padding: '2px 6px', maxWidth: 100, marginLeft: 'auto' }}
                        value={editAmount} onChange={e => setEditAmount(e.target.value)}
                        min="0" step="0.01" />
                    ) : (
                      <>{isRefund ? '- ' : '+ '}{formatCurrency(parseFloat(p.amount) || 0)}</>
                    )}
                  </td>
                  <td>
                    {isEditing ? (
                      <div className="d-flex gap-1">
                        <button className="btn btn-sm btn-success" style={{ fontSize: 10, padding: '2px 6px' }}
                          onClick={() => saveEdit(p.id)} disabled={saving}>
                          <i className="bi bi-check-lg"></i>
                        </button>
                        <button className="btn btn-sm btn-secondary" style={{ fontSize: 10, padding: '2px 6px' }}
                          onClick={() => setEditingId(null)} disabled={saving}>
                          <i className="bi bi-x-lg"></i>
                        </button>
                      </div>
                    ) : p.locked ? (
                      <span title={`Locked by ${p.locked_by || 'shift handover'}`}
                        style={{ fontSize: 10, color: '#94a3b8', padding: '2px 6px' }}>
                        <i className="bi bi-lock-fill"></i>
                      </span>
                    ) : (
                      <div className="d-flex gap-1 justify-content-end">
                        <button className="btn btn-sm btn-outline-secondary" style={{ fontSize: 10, padding: '2px 6px' }}
                          title="Edit method/reference/amount" onClick={() => startEdit(p)}>
                          <i className="bi bi-pencil"></i>
                        </button>
                        <button className="btn btn-sm btn-outline-danger" style={{ fontSize: 10, padding: '2px 6px' }}
                          title="Delete payment" onClick={() => deletePayment(p.id)} disabled={saving}>
                          <i className="bi bi-trash"></i>
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
