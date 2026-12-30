import { useState, useEffect } from 'react';
import dayjs, { now, workingDate } from '../../../utils/clock';
import { Modal } from 'react-bootstrap';
import { formatDate, formatCurrency, capitalize } from '../../../utils/formatters';
import { gstInclusiveRate, gstExclusiveRate } from '../hooks/useFrontDesk';
import { useApi } from '../../../hooks/useApi';
import toast from 'react-hot-toast';
import { getOtaPayer, getOtaName } from '../../../utils/otaPayer';
import ChangeOccupancyPanel from '../../reservations/components/ChangeOccupancyPanel';

export default function CheckOutModal({
  showCheckOutModal, setShowCheckOutModal, checkOutData, selectedRoom,
  coGuest, coRoom, coBilling, coNights, coRate, roomCharges,
  restaurantCharges, restaurantItems, coSubtotal, coGst, coGrandTotal,
  coAdvance, coBalance,
  showTransferSection, setShowTransferSection,
  transferRoomId, setTransferRoomId, transferReason, setTransferReason,
  transferAdjustRate, setTransferAdjustRate, transferLoading,
  availableTransferRooms, selectedTransferRoom, handleRoomTransfer,
  sendInvoice, setSendInvoice, checkOutAt, setCheckOutAt,
  handleCheckOut, handleGroupCheckOut, handleConvertToNightly,
  navigate, fetchData, setCheckOutData,
  showRestaurantCharges, setShowRestaurantCharges,
}) {
  // Agoda etc. collect from the guest and pay the hotel later: the balance is owed by the channel
  const otaPayer = getOtaPayer(checkOutData?.source, checkOutData?.ota_payment);
  const otaName = getOtaName(checkOutData?.source);
  const [switchingOtaPayment, setSwitchingOtaPayment] = useState(false);
  // Fix a wrongly-set OTA booking: prepaid by OTA ↔ pay at hotel
  const switchOtaPayment = async (mode) => {
    if (!checkOutData?.id) return;
    try {
      setSwitchingOtaPayment(true);
      await apiPatch(`/reservations/${checkOutData.id}/ota-payment`, { ota_payment: mode });
      if (setCheckOutData) setCheckOutData({ ...checkOutData, ota_payment: mode });
      toast.success(mode === 'prepaid' ? `Marked as prepaid by ${otaName}` : 'Marked as pay at hotel');
      if (fetchData) fetchData(true);
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to update');
    } finally {
      setSwitchingOtaPayment(false);
    }
  };
  const otaDue = !!(otaPayer && coBilling && coBalance > 0);
  const checkoutBlocked = !coBilling || (coBalance !== 0 && !otaDue);
  const { get: apiGet, post, patch: apiPatch } = useApi();
  const [showConvert, setShowConvert] = useState(false);
  const [convertDate, setConvertDate] = useState('');
  const [convertRate, setConvertRate] = useState('');
  const [convertLoading, setConvertLoading] = useState(false);

  const isHourly = checkOutData?.booking_type === 'hourly';

  // Group stay: one guest often pays for every room at once and the money lands on one bill.
  // Show the whole group's position and let staff spread the extra to the rooms that still owe.
  const groupId = checkOutData?.group_id;
  const [groupPay, setGroupPay] = useState(null);
  const [adjusting, setAdjusting] = useState(false);
  const [groupTick, setGroupTick] = useState(0); // bump to reload the group table
  useEffect(() => {
    if (!showCheckOutModal || !groupId) { setGroupPay(null); return; }
    let alive = true;
    apiGet(`/billing/group/${groupId}/rebalance`, { silent: true })
      .then(r => { if (alive) setGroupPay(r.data); })
      .catch(() => { if (alive) setGroupPay(null); });
    return () => { alive = false; };
  }, [showCheckOutModal, groupId, coBilling?.paid_amount, coBilling?.grand_total, groupTick]);
  const groupRooms = groupPay?.rooms || [];
  const groupTotal = groupRooms.reduce((s, r) => s + r.total, 0);
  const groupPaid = groupRooms.reduce((s, r) => s + r.paid, 0);
  const groupBalance = Math.round((groupTotal - groupPaid) * 100) / 100;
  // Net across the group (an OTA's pay-later balance doesn't count): check-out spreads the payment itself
  const groupNet = Math.round(groupRooms.reduce((s, r) => s + (r.balance > 0 && getOtaPayer(r.source, r.ota_payment) ? 0 : r.balance), 0) * 100) / 100;
  const groupUnsettled = groupRooms.length > 0 ? Math.abs(groupNet) >= 1 : checkoutBlocked;
  // Reload this room's bill in place (after settling / changing occupancy) so the screen stays open
  const refreshStay = async (patch = {}) => {
    try {
      const r = coBilling?.id ? await apiGet(`/billing/${coBilling.id}`, { silent: true }) : null;
      if (setCheckOutData) setCheckOutData({ ...checkOutData, ...patch, ...(r?.data ? { billing: { ...coBilling, ...r.data } } : {}) });
    } catch { /* list refresh below still runs */ }
    setGroupTick(n => n + 1);
    if (fetchData) fetchData(true);
  };

  // Settle Group: one payer collects the group's due / takes the group's refund here
  const [settleAmount, setSettleAmount] = useState('');
  const [settleMethod, setSettleMethod] = useState('cash');
  const [settleRef, setSettleRef] = useState('');
  const [settling, setSettling] = useState(false);
  useEffect(() => { setSettleAmount(''); setSettleRef(''); }, [groupId, showCheckOutModal]);
  const settleGroup = async () => {
    const action = groupNet > 0 ? 'collect' : 'refund';
    const amt = settleAmount === '' ? Math.abs(groupNet) : parseFloat(settleAmount);
    if (!(amt > 0)) { toast.error('Enter an amount'); return; }
    if (!window.confirm(`${action === 'refund' ? 'Refund' : 'Collect'} ${formatCurrency(amt)} (${settleMethod.toUpperCase()}) for group ${groupId}?`)) return;
    try {
      setSettling(true);
      const r = await post(`/billing/group/${groupId}/settle`, {
        action, amount: amt, payment_method: settleMethod, transaction_ref: settleRef || undefined,
      }, { silent: true });
      toast.success(r.data?.message || 'Done', { duration: 6000 });
      setSettleAmount(''); setSettleRef('');
      await refreshStay();
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed');
    } finally {
      setSettling(false);
    }
  };

  // Group discount: one figure for the whole group, split across the rooms by their bills
  const [showGroupDisc, setShowGroupDisc] = useState(false);
  const [gdType, setGdType] = useState('amount');
  const [gdValue, setGdValue] = useState('');
  const [gdReason, setGdReason] = useState('');
  const [gdSaving, setGdSaving] = useState(false);
  useEffect(() => { setShowGroupDisc(false); setGdValue(''); setGdReason(''); }, [groupId, showCheckOutModal]);
  const gdOff = (() => {
    const v = parseFloat(gdValue) || 0;
    const off = gdType === 'percent' ? Math.round((groupTotal || 0) * Math.min(100, v) / 100) : Math.round(v);
    return Math.min(off, Math.floor(groupTotal || 0));
  })();
  const applyGroupDiscount = async (remove = false) => {
    if (!remove && !(gdOff > 0)) { toast.error('Enter the discount'); return; }
    if (!remove && !gdReason.trim()) { toast.error('Give a reason for the discount'); return; }
    if (!window.confirm(remove
      ? `Remove the discounts from all rooms of group ${groupId}?`
      : `Give ${formatCurrency(gdOff)} discount on the whole group? Group total ${formatCurrency(groupTotal)} → ${formatCurrency(groupTotal - gdOff)}`)) return;
    try {
      setGdSaving(true);
      const r = await post(`/billing/group/${groupId}/discount`, remove
        ? { discount_value: 0 }
        : { discount_type: gdType, discount_value: parseFloat(gdValue), discount_reason: gdReason.trim() }, { silent: true });
      toast.success(r.data?.message || 'Done', { duration: 7000 });
      setGdValue(''); setGdReason(''); setShowGroupDisc(false);
      await refreshStay();
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed');
    } finally {
      setGdSaving(false);
    }
  };

  // Change occupancy (Single / Double / Triple)
  const [showOccupancy, setShowOccupancy] = useState(false);
  useEffect(() => { setShowOccupancy(false); }, [checkOutData?.id, showCheckOutModal]);

  // Extra bed price per night incl. GST as typed by staff; null = use the room's configured charge
  const [extraBedPrice, setExtraBedPrice] = useState(null);
  useEffect(() => { setExtraBedPrice(null); }, [checkOutData?.id, showCheckOutModal]);

  const adjustGroupPayment = async () => {
    try {
      setAdjusting(true);
      const r = await post(`/billing/group/${groupId}/rebalance`, {});
      toast.success(r.data?.message || 'Payment adjusted');
      await refreshStay();
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to adjust payment');
    } finally {
      setAdjusting(false);
    }
  };

  return (
    <Modal show={showCheckOutModal} onHide={() => setShowCheckOutModal(false)} centered size="lg">
      <div className="modal-content" style={{ borderRadius: 16, border: 'none' }}>
        <div className="modal-header" style={{ background: 'linear-gradient(135deg, #f97316 0%, #ea580c 100%)', color: '#fff', borderRadius: '16px 16px 0 0' }}>
          <h5 className="modal-title"><i className="bi bi-box-arrow-right me-2"></i>Guest Check-Out</h5>
          <button type="button" className="btn-close btn-close-white" onClick={() => setShowCheckOutModal(false)}></button>
        </div>
        <div className="modal-body" style={{ padding: 24 }}>
          <div className="row g-3">
            {/* Group Banner */}
            {checkOutData?.group_id && (
              <div className="col-12">
                <div style={{ background: 'linear-gradient(135deg, #fef3c7 0%, #fde68a 100%)', border: '2px solid #f59e0b', borderRadius: 10, padding: '10px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: 13, fontWeight: 700, color: '#92400e' }}>
                    <i className="bi bi-people-fill me-2"></i>Group Booking: {checkOutData.group_id}
                  </span>
                  <button className="btn btn-sm" style={{ background: groupUnsettled ? '#9ca3af' : '#f59e0b', color: '#fff', fontWeight: 700, borderRadius: 6, fontSize: 12, cursor: groupUnsettled ? 'not-allowed' : 'pointer' }}
                    onClick={() => handleGroupCheckOut(checkOutData.group_id)}
                    disabled={groupUnsettled}
                    title={groupUnsettled ? (groupNet > 0 ? `Group still owes ${formatCurrency(groupNet)}` : `Refund ${formatCurrency(-groupNet)} first`) : 'Payment is spread across the rooms automatically'}>
                    <i className="bi bi-check-all me-1"></i>Check Out Entire Group
                  </button>
                </div>
                {groupRooms.length > 1 && (
                  <div style={{ border: '1px solid #fde68a', borderRadius: 10, background: '#fffbeb', padding: '10px 16px', marginTop: 8 }}>
                    <table className="table table-sm mb-2" style={{ fontSize: 13, '--bs-table-bg': 'transparent' }}>
                      <thead>
                        <tr>
                          <th style={{ color: '#92400e' }}>Room</th>
                          <th className="text-end" style={{ color: '#92400e' }}>Bill</th>
                          <th className="text-end" style={{ color: '#92400e' }}>Paid</th>
                          <th className="text-end" style={{ color: '#92400e' }}>Balance</th>
                        </tr>
                      </thead>
                      <tbody>
                        {groupRooms.map(r => (
                          <tr key={r.reservation_id} style={{ fontWeight: r.reservation_id === checkOutData.id ? 700 : 400 }}>
                            <td>{r.room}{r.reservation_id === checkOutData.id ? ' (this room)' : ''}</td>
                            <td className="text-end">{formatCurrency(r.total)}</td>
                            <td className="text-end">{formatCurrency(r.paid)}</td>
                            <td className="text-end" style={{ color: r.balance >= 1 ? '#dc2626' : r.balance <= -1 ? '#16a34a' : undefined }}>
                              {r.balance <= -1 ? `Extra ${formatCurrency(-r.balance)}` : formatCurrency(Math.max(0, r.balance))}
                            </td>
                          </tr>
                        ))}
                        <tr style={{ fontWeight: 700 }}>
                          <td>Whole group</td>
                          <td className="text-end">{formatCurrency(groupTotal)}</td>
                          <td className="text-end">{formatCurrency(groupPaid)}</td>
                          <td className="text-end" style={{ color: groupBalance >= 1 ? '#dc2626' : groupBalance <= -1 ? '#16a34a' : undefined }}>
                            {groupBalance >= 1 ? `Due ${formatCurrency(groupBalance)}` : groupBalance <= -1 ? `Refund ${formatCurrency(-groupBalance)}` : 'Settled'}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                    {groupPay?.can_adjust && (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                        <span style={{ fontSize: 12, color: '#92400e' }}>
                          The group's payment is on one room's bill. Move the extra to the rooms that still owe.
                        </span>
                        <button type="button" className="btn btn-sm" disabled={adjusting}
                          style={{ background: '#d97706', color: '#fff', fontWeight: 700, borderRadius: 6, fontSize: 12, whiteSpace: 'nowrap' }}
                          onClick={adjustGroupPayment}>
                          {adjusting ? <span className="spinner-border spinner-border-sm"></span> : <><i className="bi bi-arrow-left-right me-1"></i>Adjust payment across rooms</>}
                        </button>
                      </div>
                    )}
                    {/* Group discount: entered once, split across the rooms */}
                    <div style={{ marginTop: 8 }}>
                      {!showGroupDisc ? (
                        <div className="d-flex gap-3">
                          <button type="button" className="btn btn-link btn-sm p-0" style={{ fontSize: 12, color: '#7c3aed', fontWeight: 600 }} onClick={() => setShowGroupDisc(true)}>
                            <i className="bi bi-tag me-1"></i>Group discount
                          </button>
                          <button type="button" className="btn btn-link btn-sm p-0" style={{ fontSize: 12, color: '#9ca3af' }} disabled={gdSaving}
                            title="Take the discount off every room of this group" onClick={() => applyGroupDiscount(true)}>
                            Remove group discount
                          </button>
                        </div>
                      ) : (
                        <div style={{ background: '#faf5ff', border: '1px solid #e9d5ff', borderRadius: 8, padding: 10 }}>
                          <div style={{ fontSize: 13, fontWeight: 700, color: '#6b21a8', marginBottom: 6 }}>
                            <i className="bi bi-tag me-1"></i>Group discount — split across {groupRooms.length} rooms
                          </div>
                          <div className="row g-2 align-items-end">
                            <div className="col-4">
                              <label style={{ fontSize: 11, color: '#6b21a8' }}>Discount (incl. GST)</label>
                              <div className="input-group input-group-sm">
                                <select className="form-select form-select-sm" style={{ maxWidth: 76, flex: "0 0 76px" }} value={gdType} onChange={e => setGdType(e.target.value)}>
                                  <option value="amount">₹</option>
                                  <option value="percent">%</option>
                                </select>
                                <input type="number" min="0" className="form-control form-control-sm" value={gdValue} onChange={e => setGdValue(e.target.value)} />
                              </div>
                            </div>
                            <div className="col-5">
                              <label style={{ fontSize: 11, color: '#6b21a8' }}>Reason *</label>
                              <input className="form-control form-control-sm" placeholder="e.g. group rate agreed" value={gdReason} onChange={e => setGdReason(e.target.value)} />
                            </div>
                            <div className="col-3 d-flex gap-1">
                              <button type="button" className="btn btn-sm w-100" disabled={gdSaving}
                                style={{ background: '#7c3aed', color: '#fff', fontWeight: 700, borderRadius: 6 }} onClick={() => applyGroupDiscount(false)}>
                                {gdSaving ? <span className="spinner-border spinner-border-sm"></span> : 'Apply'}
                              </button>
                              <button type="button" className="btn btn-sm btn-light" onClick={() => setShowGroupDisc(false)}><i className="bi bi-x"></i></button>
                            </div>
                          </div>
                          {gdOff > 0 && (
                            <div style={{ fontSize: 12, color: '#6b21a8', marginTop: 6 }}>
                              Group total {formatCurrency(groupTotal)} → <strong>{formatCurrency(groupTotal - gdOff)}</strong> ({formatCurrency(gdOff)} off, shared by each room's bill)
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                    {/* Settle Group: one payer pays the group's due / gets the group's extra back */}
                    {Math.abs(groupNet) >= 1 && (
                      <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px dashed #f59e0b' }}>
                        <div style={{ fontSize: 13, fontWeight: 700, color: groupNet > 0 ? '#b91c1c' : '#15803d', marginBottom: 6 }}>
                          <i className={`bi ${groupNet > 0 ? 'bi-cash-coin' : 'bi-arrow-counterclockwise'} me-1`}></i>
                          Settle group: {groupNet > 0 ? `collect ${formatCurrency(groupNet)}` : `refund ${formatCurrency(-groupNet)}`}
                        </div>
                        <div className="row g-2 align-items-end">
                          <div className="col-3">
                            <label style={{ fontSize: 11, color: '#92400e' }}>Amount</label>
                            <input type="number" min="0" className="form-control form-control-sm" style={{ borderRadius: 6 }}
                              placeholder={String(Math.abs(groupNet))} value={settleAmount} onChange={e => setSettleAmount(e.target.value)} />
                          </div>
                          <div className="col-3">
                            <label style={{ fontSize: 11, color: '#92400e' }}>Method</label>
                            <select className="form-select form-select-sm" style={{ borderRadius: 6 }} value={settleMethod} onChange={e => setSettleMethod(e.target.value)}>
                              <option value="cash">Cash</option>
                              <option value="upi">UPI</option>
                              <option value="card">Card</option>
                              <option value="bank_transfer">Bank transfer</option>
                            </select>
                          </div>
                          <div className="col-3">
                            <label style={{ fontSize: 11, color: '#92400e' }}>Reference</label>
                            <input className="form-control form-control-sm" style={{ borderRadius: 6 }} placeholder="Optional"
                              value={settleRef} onChange={e => setSettleRef(e.target.value)} />
                          </div>
                          <div className="col-3">
                            <button type="button" className="btn btn-sm w-100" disabled={settling}
                              style={{ background: groupNet > 0 ? '#dc2626' : '#16a34a', color: '#fff', fontWeight: 700, borderRadius: 6 }}
                              onClick={settleGroup}>
                              {settling ? <span className="spinner-border spinner-border-sm"></span> : groupNet > 0 ? 'Collect' : 'Refund'}
                            </button>
                          </div>
                        </div>
                        <div style={{ fontSize: 11, color: '#92400e', marginTop: 4 }}>
                          Spread across the rooms automatically. Then click Check Out Entire Group.
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
            {/* Meal Plan Badge */}
            {checkOutData?.meal_plan && checkOutData.meal_plan !== 'none' && (
              <div className="col-12">
                <div style={{ background: '#fef9c3', border: '1px solid #fde047', borderRadius: 10, padding: '8px 16px', display: 'flex', alignItems: 'center', gap: 8 }}>
                  <i className="bi bi-cup-hot-fill" style={{ color: '#f59e0b' }}></i>
                  <span style={{ fontSize: 13, fontWeight: 700, color: '#92400e' }}>
                    Meal Plan: {checkOutData.meal_plan === 'both' ? 'Breakfast + Dinner' : checkOutData.meal_plan === 'breakfast' ? 'Breakfast Only' : 'Dinner Only'}
                  </span>
                </div>
              </div>
            )}
            {/* Convert Hourly → Nightly Banner */}
            {isHourly && (
              <div className="col-12">
                <div style={{ background: 'linear-gradient(135deg, #eff6ff 0%, #dbeafe 100%)', border: '1px solid #93c5fd', borderRadius: 10, padding: '8px 16px' }}>
                  {!showConvert ? (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <span style={{ fontSize: 13, fontWeight: 700, color: '#1e40af' }}>
                        <i className="bi bi-clock-fill me-1"></i>
                        Short Stay ({checkOutData.expected_hours || '-'}hrs)
                      </span>
                      <button className="btn btn-sm" style={{ background: '#2563eb', color: '#fff', fontWeight: 700, borderRadius: 6, fontSize: 12 }}
                        onClick={() => { setConvertRate(coRoom.base_rate || ''); setConvertDate(''); setShowConvert(true); }}>
                        <i className="bi bi-arrow-repeat me-1"></i>Convert to Nightly Stay
                      </button>
                    </div>
                  ) : (
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 700, color: '#1e40af', marginBottom: 8 }}>
                        <i className="bi bi-arrow-repeat me-1"></i>Convert to Nightly Stay
                      </div>
                      <div className="row g-2 align-items-end">
                        <div className="col-md-4">
                          <label style={{ fontSize: 11, color: '#64748b' }}>Check-out Date</label>
                          <input type="date" className="form-control form-control-sm" style={{ borderRadius: 8 }}
                            value={convertDate} onChange={e => setConvertDate(e.target.value)}
                            min={new Date(new Date(checkOutData.check_in_date).getTime() + 86400000).toISOString().split('T')[0]}
                          />
                        </div>
                        <div className="col-md-4">
                          <label style={{ fontSize: 11, color: '#64748b' }}>Rate/Night</label>
                          <input type="number" className="form-control form-control-sm" style={{ borderRadius: 8 }}
                            value={convertRate} onChange={e => setConvertRate(e.target.value)} min="0" placeholder="₹"
                          />
                        </div>
                        <div className="col-md-4 d-flex gap-2">
                          <button className="btn btn-sm flex-fill" style={{ background: '#2563eb', color: '#fff', borderRadius: 8, fontWeight: 600 }}
                            disabled={!convertDate || !convertRate || convertLoading}
                            onClick={async () => {
                              setConvertLoading(true);
                              try { await handleConvertToNightly(convertDate, Number(convertRate)); }
                              finally { setConvertLoading(false); }
                            }}>
                            {convertLoading ? <span className="spinner-border spinner-border-sm"></span> : 'Confirm'}
                          </button>
                          <button className="btn btn-sm btn-outline-secondary" style={{ borderRadius: 8 }}
                            onClick={() => setShowConvert(false)}>
                            <i className="bi bi-x-lg"></i>
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
            {/* Guest & Room Info */}
            <div className="col-md-6">
              <div style={{ background: '#f8fafc', padding: '12px 16px', borderRadius: 10 }}>
                <small style={{ color: '#64748b', display: 'block' }}>Guest Name</small>
                <strong style={{ color: '#1a1a2e' }}>{coGuest.first_name} {coGuest.last_name}</strong>
              </div>
            </div>
            <div className="col-md-6">
              <div style={{ background: '#f8fafc', padding: '12px 16px', borderRadius: 10 }}>
                <small style={{ color: '#64748b', display: 'block' }}>Room</small>
                <strong style={{ color: '#1a1a2e' }}>{coRoom.room_number} - {capitalize(coRoom.room_type)}</strong>
              </div>
            </div>

            {/* Itemized Billing Table */}
            <div className="col-12">
              <table className="table table-sm mb-0" style={{ fontSize: 14 }}>
                <thead>
                  <tr>
                    <th>Item Description</th>
                    <th className="text-end">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {/* Room Charges (one line per rate when the rate changed mid-stay) */}
                  {(() => {
                    const roomLines = (coBilling?.items || []).filter(i => i.item_type === 'room_charge');
                    if (roomLines.length > 1) {
                      return roomLines.map(i => (
                        <tr key={`rc-${i.id}`}>
                          <td>
                            {i.description}
                            {(parseInt(i.quantity) || 1) > 1 && (
                              <span style={{ color: '#64748b', fontSize: 12, marginLeft: 6 }}>
                                ({parseInt(i.quantity)} × {formatCurrency(parseFloat(i.unit_price) || (parseFloat(i.amount) || 0) / parseInt(i.quantity))})
                              </span>
                            )}
                          </td>
                          <td className="text-end">{formatCurrency(parseFloat(i.amount) || 0)}</td>
                        </tr>
                      ));
                    }
                    return (
                      <tr>
                        <td>Room Charges ({coNights} night{coNights !== 1 ? 's' : ''} x {formatCurrency(coRate)})</td>
                        <td className="text-end">{formatCurrency(roomCharges)}</td>
                      </tr>
                    );
                  })()}

                  {/* Restaurant Charges - Itemized */}
                  {restaurantCharges > 0 && (
                    <>
                      <tr style={{ background: '#fff7ed' }}>
                        <td colSpan="2" style={{ padding: '8px 12px' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span style={{ fontWeight: 600, color: '#9a3412' }}>
                              <i className="bi bi-cup-hot me-1"></i> Restaurant Charges
                            </span>
                            <span style={{ fontWeight: 600, color: '#9a3412' }}>{formatCurrency(restaurantCharges)}</span>
                          </div>
                        </td>
                      </tr>
                      {restaurantItems.map((item, idx) => (
                          <tr key={idx} style={{ background: '#fffbeb' }}>
                            <td style={{ paddingLeft: 28, color: '#92400e', fontSize: 13 }}>
                              <i className="bi bi-cup-hot me-1" style={{ fontSize: 11 }}></i> {item.description}
                              {item.date && <span style={{ fontSize: 11, color: '#a16207', marginLeft: 6 }}>({item.date})</span>}
                            </td>
                            <td className="text-end" style={{ color: '#92400e', fontSize: 13 }}>{formatCurrency(item.amount)}</td>
                          </tr>
                      ))}
                    </>
                  )}

                  {/* Service/Extra Charges (extra bed, laundry, etc.) */}
                  {coBilling?.items?.filter(i => !['room_charge', 'restaurant', 'tax', 'discount'].includes(i.item_type)).length > 0 && (
                    <>
                      {coBilling.items.filter(i => !['room_charge', 'restaurant', 'tax', 'discount'].includes(i.item_type)).map((item, idx) => (
                        <tr key={`svc-${idx}`} style={{ background: '#fef3c7' }}>
                          <td style={{ color: '#92400e', fontSize: 13 }}>
                            <i className="bi bi-house-add me-1" style={{ fontSize: 11 }}></i> {item.description}
                          </td>
                          <td className="text-end" style={{ color: '#92400e', fontSize: 13 }}>{formatCurrency(parseFloat(item.amount))}</td>
                        </tr>
                      ))}
                    </>
                  )}

                  {/* Subtotal */}
                  {coBilling && parseFloat(coBilling.subtotal) !== roomCharges && (
                    <tr>
                      <td>Subtotal</td>
                      <td className="text-end">{formatCurrency(coSubtotal)}</td>
                    </tr>
                  )}

                  {/* GST Breakdown */}
                  {coBilling ? (
                    <>
                      {parseFloat(coBilling.cgst_amount) > 0 && (
                        <tr><td>CGST</td><td className="text-end">{formatCurrency(parseFloat(coBilling.cgst_amount))}</td></tr>
                      )}
                      {parseFloat(coBilling.sgst_amount) > 0 && (
                        <tr><td>SGST</td><td className="text-end">{formatCurrency(parseFloat(coBilling.sgst_amount))}</td></tr>
                      )}
                      {parseFloat(coBilling.igst_amount) > 0 && (
                        <tr><td>IGST</td><td className="text-end">{formatCurrency(parseFloat(coBilling.igst_amount))}</td></tr>
                      )}
                    </>
                  ) : (
                    <tr><td>GST (5%)</td><td className="text-end">{formatCurrency(coGst)}</td></tr>
                  )}

                  <tr style={{ background: '#f0fdf4' }}>
                    <td><strong>Grand Total</strong></td>
                    <td className="text-end"><strong>{formatCurrency(coGrandTotal)}</strong></td>
                  </tr>

                  {/* Discount Row (from billing) */}
                  {coBilling && parseFloat(coBilling.discount_amount) > 0 && (
                    <tr style={{ color: '#8b5cf6' }}>
                      <td><i className="bi bi-tag me-1"></i>OM Discount</td>
                      <td className="text-end">- {formatCurrency(parseFloat(coBilling.discount_amount))}</td>
                    </tr>
                  )}
                  {coAdvance > 0 && (
                    <tr style={{ color: '#10b981' }}>
                      <td>{coBilling ? 'Paid Amount' : 'Advance Paid'}</td>
                      <td className="text-end">- {formatCurrency(coAdvance)}</td>
                    </tr>
                  )}
                  <tr style={{ background: otaDue ? '#f5f3ff' : coBalance < 0 ? '#f0fdf4' : '#eff6ff' }}>
                    <td><strong>{otaDue ? `Yet to pay from ${otaPayer}` : coBalance < 0 ? 'Refundable Amount' : 'Balance Due'}</strong></td>
                    <td className="text-end"><strong style={{ color: otaDue ? '#6d28d9' : coBalance < 0 ? '#16a34a' : coBalance > 0 ? '#dc2626' : '#1a1a2e' }}>{coBalance < 0 ? formatCurrency(Math.abs(coBalance)) : formatCurrency(coBalance)}</strong></td>
                  </tr>
                </tbody>
              </table>
            </div>

            {/* Change Occupancy (Single / Double / Triple) */}
            {checkOutData?.id && !isHourly && (
              <div className="col-12">
                <div style={{ background: '#f5f3ff', border: '1px solid #c4b5fd', borderRadius: 12, padding: 16 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: showOccupancy ? 12 : 0 }}>
                    <label style={{ fontSize: 14, fontWeight: 600, color: '#6d28d9', display: 'flex', alignItems: 'center', gap: 8 }}>
                      <i className="bi bi-people"></i> Change Occupancy
                      <span style={{ fontSize: 12, fontWeight: 400, color: '#7c3aed' }}>({checkOutData.adults || '-'} adult{checkOutData.adults > 1 ? 's' : ''})</span>
                    </label>
                    <div className="form-check form-switch">
                      <input className="form-check-input" type="checkbox" style={{ width: 40, height: 20 }}
                        checked={showOccupancy} onChange={e => setShowOccupancy(e.target.checked)} />
                    </div>
                  </div>
                  {showOccupancy && (
                    <ChangeOccupancyPanel
                      key={`${checkOutData.id}-${checkOutData.adults}`}
                      reservation={checkOutData}
                      room={checkOutData.room || checkOutData.Room || selectedRoom || coRoom}
                      onCancel={() => setShowOccupancy(false)}
                      onDone={async (_res, patch) => { setShowOccupancy(false); await refreshStay(patch); }}
                    />
                  )}
                </div>
              </div>
            )}

            {/* Room Transfer Section */}
            <div className="col-12">
              <div style={{ background: 'linear-gradient(135deg, #eff6ff 0%, #dbeafe 100%)', border: '1px solid #93c5fd', borderRadius: 12, padding: 16 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: showTransferSection ? 12 : 0 }}>
                  <label style={{ fontSize: 14, fontWeight: 600, color: '#1d4ed8', display: 'flex', alignItems: 'center', gap: 8 }}>
                    <i className="bi bi-arrow-left-right"></i> Room Transfer
                  </label>
                  <div className="form-check form-switch">
                    <input className="form-check-input" type="checkbox" id="enableTransfer" style={{ width: 40, height: 20 }}
                      checked={showTransferSection}
                      onChange={e => { setShowTransferSection(e.target.checked); if (!e.target.checked) { setTransferRoomId(''); setTransferReason(''); setTransferAdjustRate(false); } }}
                    />
                  </div>
                </div>

                {showTransferSection && (
                  <>
                    {/* Current Room Info */}
                    <div style={{ background: '#fff', borderRadius: 8, padding: '10px 14px', marginBottom: 12, display: 'flex', alignItems: 'center', gap: 12, border: '1px solid #e2e8f0' }}>
                      <i className="bi bi-door-open-fill" style={{ fontSize: 20, color: '#64748b' }}></i>
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 700, color: '#1e293b' }}>Current: Room {coRoom.room_number}</div>
                        <div style={{ fontSize: 12, color: '#64748b' }}>{capitalize(coRoom.room_type)} &middot; Floor {coRoom.floor} &middot; {formatCurrency(checkOutData?.booking_type === 'hourly' ? (parseFloat(checkOutData?.hourly_rate) || coRate) : coRate)}/{checkOutData?.booking_type === 'hourly' ? 'hr' : 'night'}</div>
                      </div>
                    </div>

                    {/* Transfer Reason */}
                    <div className="mb-2">
                      <select className="form-select form-select-sm" value={transferReason} onChange={e => setTransferReason(e.target.value)} style={{ borderRadius: 8 }}>
                        <option value="">Select reason for transfer...</option>
                        <option value="AC/Heating not working">AC/Heating not working</option>
                        <option value="Plumbing issue">Plumbing issue</option>
                        <option value="Noise complaint">Noise complaint</option>
                        <option value="Room upgrade request">Room upgrade request</option>
                        <option value="Room downgrade request">Room downgrade request</option>
                        <option value="Electrical issue">Electrical issue</option>
                        <option value="Cleanliness issue">Cleanliness issue</option>
                        <option value="Guest preference">Guest preference</option>
                        <option value="Maintenance required">Maintenance required</option>
                        <option value="Other">Other</option>
                      </select>
                    </div>

                    {/* Available Rooms */}
                    <div style={{ fontSize: 12, fontWeight: 600, color: '#475569', marginBottom: 6 }}>Select New Room:</div>
                    <div style={{ maxHeight: 200, overflowY: 'auto', border: '1px solid #e2e8f0', borderRadius: 8, background: '#fff' }}>
                      {availableTransferRooms.length === 0 ? (
                        <div style={{ padding: 16, textAlign: 'center', color: '#94a3b8', fontSize: 13 }}>No available rooms for transfer</div>
                      ) : (
                        availableTransferRooms.map(r => (
                          <div key={r.id}
                            onClick={() => setTransferRoomId(String(r.id))}
                            style={{
                              padding: '8px 14px',
                              cursor: 'pointer',
                              borderBottom: '1px solid #f1f5f9',
                              background: transferRoomId === String(r.id) ? '#eff6ff' : '#fff',
                              border: transferRoomId === String(r.id) ? '2px solid #3b82f6' : '2px solid transparent',
                              borderRadius: transferRoomId === String(r.id) ? 8 : 0,
                              display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                            }}
                          >
                            <div>
                              <span style={{ fontWeight: 700, fontSize: 14, color: '#1e293b' }}>{r.room_number}</span>
                              <span style={{ fontSize: 12, color: '#64748b', marginLeft: 8 }}>{capitalize(r.room_type)} &middot; Floor {r.floor}</span>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <span style={{ fontSize: 13, fontWeight: 600, color: '#16a34a' }}>{formatCurrency(checkOutData?.booking_type === 'hourly' ? (parseFloat(r.hourly_rate) || Math.round(r.base_rate * 0.35)) : r.base_rate)}{checkOutData?.booking_type === 'hourly' ? '/hr' : ''}</span>
                              <span style={{
                                fontSize: 10, fontWeight: 700, padding: '2px 6px', borderRadius: 4,
                                background: r.status === 'available' ? '#dcfce7' : '#fef9c3',
                                color: r.status === 'available' ? '#166534' : '#854d0e',
                              }}>{capitalize(r.status)}</span>
                            </div>
                          </div>
                        ))
                      )}
                    </div>

                    {/* Rate Adjustment */}
                    {selectedTransferRoom && (
                      <div style={{ marginTop: 12, background: '#f8fafc', borderRadius: 8, padding: '10px 14px', border: '1px solid #e2e8f0' }}>
                        <div className="form-check" style={{ marginBottom: 4 }}>
                          <input className="form-check-input" type="checkbox" id="adjustTransferRate" checked={transferAdjustRate} onChange={e => setTransferAdjustRate(e.target.checked)} />
                          <label className="form-check-label" htmlFor="adjustTransferRate" style={{ fontSize: 13, fontWeight: 600, color: '#334155' }}>
                            Adjust rate to new room ({formatCurrency(checkOutData?.booking_type === 'hourly' ? (parseFloat(selectedTransferRoom.hourly_rate) || Math.round(selectedTransferRoom.base_rate * 0.35)) : selectedTransferRoom.base_rate)}/{checkOutData?.booking_type === 'hourly' ? 'hr' : 'night'})
                          </label>
                        </div>
                        {(() => {
                          const isHourly = checkOutData?.booking_type === 'hourly';
                          const currentRate = isHourly ? (parseFloat(checkOutData?.hourly_rate) || coRate) : coRate;
                          const newRate = isHourly ? (parseFloat(selectedTransferRoom.hourly_rate) || Math.round(selectedTransferRoom.base_rate * 0.35)) : selectedTransferRoom.base_rate;
                          return newRate !== currentRate && (
                          <small style={{ color: newRate > currentRate ? '#dc2626' : '#16a34a', fontSize: 12, marginLeft: 24 }}>
                            {newRate > currentRate ? '+' : ''}{formatCurrency(newRate - currentRate)} difference per {isHourly ? 'hour' : 'night'}
                          </small>
                          );
                        })()}
                        )}
                      </div>
                    )}

                    {/* Transfer Button */}
                    <button type="button" className="btn btn-sm w-100 mt-3"
                      style={{ background: '#2563eb', color: '#fff', borderRadius: 8, fontWeight: 600, padding: '8px 0' }}
                      disabled={!transferRoomId || transferLoading}
                      onClick={handleRoomTransfer}
                    >
                      {transferLoading ? (
                        <><span className="spinner-border spinner-border-sm me-2"></span>Transferring...</>
                      ) : (
                        <><i className="bi bi-arrow-left-right me-2"></i>Transfer to Room {selectedTransferRoom?.room_number || ''}</>
                      )}
                    </button>
                    <small style={{ color: '#64748b', fontSize: 11, marginTop: 6, display: 'block', textAlign: 'center' }}>
                      <i className="bi bi-info-circle me-1"></i>Transfer will move the guest without checking out. Old room will be sent for cleaning.
                    </small>
                  </>
                )}
              </div>
            </div>

            <div className="col-12">
              <div className="form-check">
                <input className="form-check-input" type="checkbox" id="sendInvoice" checked={sendInvoice} onChange={e => setSendInvoice(e.target.checked)} />
                <label className="form-check-label" htmlFor="sendInvoice">Send invoice via email</label>
              </div>
            </div>

            {/* Backdated check-out: the guest left earlier but it wasn't entered then */}
            {setCheckOutAt && (() => {
              const toLocal = (d) => { const x = new Date(d); x.setMinutes(x.getMinutes() - x.getTimezoneOffset()); return x.toISOString().slice(0, 16); };
              const nowLocal = toLocal(now());
              // Entering a past working date: any time of that day can be chosen
              const latest = workingDate ? toLocal(dayjs().endOf('day').toDate()) : nowLocal;
              const weekAgo = toLocal(now().valueOf() - 7 * 864e5);
              const inAt = checkOutData?.actual_check_in ? toLocal(checkOutData.actual_check_in) : '';
              const minAt = inAt && inAt > weekAgo ? inAt : weekAgo;
              return (
                <div className="col-12">
                  <div className="form-check">
                    <input className="form-check-input" type="checkbox" id="backdateCheckout" checked={!!checkOutAt}
                      onChange={e => setCheckOutAt(e.target.checked ? nowLocal : '')} />
                    <label className="form-check-label" htmlFor="backdateCheckout">{workingDate ? 'Choose the check-out time' : 'Guest left earlier (backdate check-out)'}</label>
                  </div>
                  {!!checkOutAt && (
                    <div className="d-flex align-items-center gap-2 mt-2 flex-wrap" style={{ background: '#fff7ed', border: '1px solid #fed7aa', borderRadius: 8, padding: '8px 12px' }}>
                      <label htmlFor="checkOutAt" style={{ fontSize: 13, fontWeight: 600, color: '#9a3412' }}>Checked out at</label>
                      <input id="checkOutAt" type="datetime-local" className="form-control form-control-sm" style={{ width: 210 }}
                        value={checkOutAt} min={minAt} max={latest} onChange={e => setCheckOutAt(e.target.value)} />
                      <small style={{ color: '#9a3412', fontSize: 11 }}>
                        Shown in Checkout History and reports with this time. Up to 7 days back, not before check-in.
                      </small>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Add Extra Bed Charge (hidden for short stay / hourly bookings) */}
            {coBilling?.id && selectedRoom?.extra_bed_charge > 0 && checkOutData?.booking_type !== 'hourly' && (() => {
              const extraBedsAdded = (coBilling.items || []).filter(i => i.item_type === 'service' && (i.description || '').toLowerCase().includes('extra bed')).length;
              const maxExtraBeds = selectedRoom.max_extra_beds || 1;
              const limitReached = extraBedsAdded >= maxExtraBeds;
              const defaultPrice = gstInclusiveRate(selectedRoom.extra_bed_charge);
              const bedPrice = extraBedPrice !== null ? (parseFloat(extraBedPrice) || 0) : defaultPrice;
              const bedNights = checkOutData?.nights || 1;
              return (
              <div className="col-12">
                <div style={{ background: limitReached ? '#f3f4f6' : '#fef3c7', border: `1px solid ${limitReached ? '#d1d5db' : '#fde68a'}`, borderRadius: 10, padding: '12px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <i className="bi bi-house-add" style={{ color: limitReached ? '#6b7280' : '#92400e', fontSize: 18 }}></i>
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 700, color: limitReached ? '#6b7280' : '#92400e' }}>Extra Bed ({extraBedsAdded}/{maxExtraBeds})</div>
                      <div style={{ fontSize: 11, color: limitReached ? '#9ca3af' : '#b45309' }}>
                        {limitReached ? 'Maximum extra beds reached' : (
                          <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                            ₹
                            <input type="number" min="0" aria-label="Extra bed price per night including GST"
                              value={extraBedPrice ?? defaultPrice}
                              onChange={e => setExtraBedPrice(e.target.value)}
                              onBlur={() => { if (extraBedPrice === '') setExtraBedPrice(null); }}
                              title="Enter the extra bed price per night incl. 5% GST"
                              style={{ width: 80, padding: '2px 6px', fontSize: 13, fontWeight: 700, border: '1px solid #fcd34d', borderRadius: 6, textAlign: 'right' }} />
                            /night (incl. GST) × {bedNights} night{bedNights > 1 ? 's' : ''} = <strong>{formatCurrency(bedPrice * bedNights)}</strong>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <button type="button" className="btn btn-sm" disabled={limitReached || !(bedPrice > 0)}
                    style={{ background: limitReached ? '#d1d5db' : '#f59e0b', color: '#fff', fontWeight: 700, borderRadius: 8, fontSize: 12, cursor: limitReached ? 'not-allowed' : 'pointer' }}
                    onClick={async () => {
                      try {
                        await post(`/billing/${coBilling.id}/items`, {
                          description: `Extra Bed (${bedNights} night${bedNights > 1 ? 's' : ''} x ${formatCurrency(bedPrice)} incl. GST)`,
                          amount: gstExclusiveRate(bedPrice * bedNights), // the bill adds GST on top
                          quantity: 1,
                          item_type: 'service',
                        });
                        toast.success(`Extra bed charge of ${formatCurrency(bedPrice * bedNights)} added to bill`);
                        fetchData();
                        setShowCheckOutModal(false);
                      } catch (err) {
                        toast.error(err?.response?.data?.message || 'Failed to add extra bed charge');
                      }
                    }}>
                    <i className="bi bi-plus-lg me-1"></i>Add to Bill
                  </button>
                </div>
              </div>
              );
            })()}

            {/* Balance owed by the booking channel (e.g. Agoda) — guest pays nothing at the desk */}
            {otaDue && (
              <div className="col-12">
                <div style={{ background: '#f5f3ff', border: '1px solid #c4b5fd', borderRadius: 10, padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 10 }}>
                  <i className="bi bi-building-check" style={{ color: '#6d28d9', fontSize: 20 }}></i>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 700, color: '#6d28d9', fontSize: 14 }}>
                      Yet to pay from {otaPayer}: {formatCurrency(coBalance)}
                    </div>
                    <div style={{ fontSize: 12, color: '#5b21b6' }}>
                      {otaPayer} booking — do not collect this from the guest. You can check out now; record the payment in Billing when {otaPayer} pays.
                    </div>
                  </div>
                  <button type="button" className="btn btn-sm btn-outline-secondary" style={{ borderRadius: 8, fontSize: 11, whiteSpace: 'nowrap' }}
                    disabled={switchingOtaPayment} onClick={() => switchOtaPayment('pay_at_hotel')}
                    title="Use this if the guest is paying at the hotel instead">
                    <i className="bi bi-arrow-left-right me-1"></i>Guest pays at hotel
                  </button>
                </div>
              </div>
            )}

            {/* Unpaid balance warning */}
            {!otaDue && (!coBilling || coBalance > 0) && (
              <div className="col-12">
                <div style={{ background: '#fef2f2', border: '1px solid #fca5a5', borderRadius: 10, padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 10 }}>
                  <i className="bi bi-exclamation-triangle-fill" style={{ color: '#dc2626', fontSize: 20 }}></i>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 700, color: '#dc2626', fontSize: 14 }}>
                      {!coBilling ? 'No Billing Record' : `Unsettled Balance: ${formatCurrency(coBalance)}`}
                    </div>
                    <div style={{ fontSize: 12, color: '#991b1b' }}>
                      {!coBilling ? 'Billing must be created before checkout.' : 'Please collect payment in the Billing section before checkout.'}
                      {otaName && checkOutData?.ota_payment === 'pay_at_hotel' && ` (${otaName} booking — pay at hotel)`}
                    </div>
                  </div>
                  {coBilling && otaName && checkOutData?.ota_payment === 'pay_at_hotel' && (
                    <button type="button" className="btn btn-sm btn-outline-secondary" style={{ borderRadius: 8, fontSize: 11, whiteSpace: 'nowrap' }}
                      disabled={switchingOtaPayment} onClick={() => switchOtaPayment('prepaid')}
                      title={`Use this if ${otaName} already collected from the guest`}>
                      <i className="bi bi-arrow-left-right me-1"></i>Prepaid by {otaName}
                    </button>
                  )}
                  {coBilling?.id && (
                    <button type="button" className="btn btn-sm" style={{ background: '#dc2626', color: '#fff', borderRadius: 8, fontWeight: 600, whiteSpace: 'nowrap' }}
                      onClick={() => { setShowCheckOutModal(false); navigate(`/billing?reservation=${checkOutData.id}`); }}>
                      <i className="bi bi-receipt me-1"></i>Go to Billing
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Refundable amount warning */}
            {coBilling && coBalance < 0 && (
              <div className="col-12">
                <div style={{ background: '#f0fdf4', border: '1px solid #86efac', borderRadius: 10, padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 10 }}>
                  <i className="bi bi-arrow-counterclockwise" style={{ color: '#16a34a', fontSize: 20 }}></i>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 700, color: '#16a34a', fontSize: 14 }}>
                      Refundable Amount: {formatCurrency(Math.abs(coBalance))}
                    </div>
                    <div style={{ fontSize: 12, color: '#166534' }}>
                      Please process the refund in Billing before checkout.
                    </div>
                  </div>
                  <button type="button" className="btn btn-sm" style={{ background: '#16a34a', color: '#fff', borderRadius: 8, fontWeight: 600, whiteSpace: 'nowrap' }}
                    onClick={() => { setShowCheckOutModal(false); navigate(`/billing?reservation=${checkOutData.id}`); }}>
                    <i className="bi bi-receipt me-1"></i>Process Refund
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
        <div className="modal-footer" style={{ border: 'none', padding: '16px 24px' }}>
          <button type="button" className="btn btn-outline-secondary" style={{ borderRadius: 10 }} onClick={() => setShowCheckOutModal(false)}>Cancel</button>
          {checkOutData?.id && (
            <button type="button" className="btn btn-outline-primary" style={{ borderRadius: 10 }}
              onClick={async () => {
                try {
                  const res = await apiGet(`/reservations/${checkOutData.id}/check-out-summary`, { responseType: 'blob', silent: true });
                  const url = URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
                  window.open(url, '_blank');
                } catch { toast.error('Failed to generate PDF'); }
              }}>
              <i className="bi bi-printer me-1"></i>Print Summary
            </button>
          )}
          {checkOutData?.group_id ? (
            <button type="button" className="btn btn-outline-warning" style={{ borderRadius: 10 }}
              onClick={() => window.open(`/billing/group/${checkOutData.group_id}/invoice`, '_blank')}>
              <i className="bi bi-people-fill me-1"></i> Group Invoice
            </button>
          ) : coBilling?.id && (
            <button type="button" className="btn btn-outline-primary" style={{ borderRadius: 10 }}
              onClick={() => window.open(`/billing/${coBilling.id}/invoice`, '_blank')}>
              <i className="bi bi-file-earmark-text me-1"></i> Invoice
            </button>
          )}
          <button type="button" className="btn" style={{ background: checkoutBlocked ? '#9ca3af' : '#f97316', color: '#fff', borderRadius: 10, padding: '10px 24px', cursor: checkoutBlocked ? 'not-allowed' : 'pointer' }} onClick={handleCheckOut} disabled={checkoutBlocked}>
            <i className="bi bi-check-lg me-1"></i> Complete Check-Out
            {otaDue ? ` (${otaPayer} to pay: ${formatCurrency(coBalance)})` : coBalance > 0 ? ` (Due: ${formatCurrency(coBalance)})` : coBalance < 0 ? ` (Refund: ${formatCurrency(Math.abs(coBalance))})` : ''}
          </button>
        </div>
      </div>
    </Modal>
  );
}
