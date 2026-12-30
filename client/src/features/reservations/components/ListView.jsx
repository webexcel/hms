import dayjs from '../../../utils/clock';
import { formatDate, capitalize } from '../../../utils/formatters';
import { getInitials, getStatusBadgeClass } from '../hooks/useReservations';
import { getOtaPayer, getOtaName } from '../../../utils/otaPayer';
import { useState } from 'react';
import { useAuth } from '../../../context/AuthContext';
import MoveAdvanceModal from './MoveAdvanceModal';
import ChangeOccupancyPanel from './ChangeOccupancyPanel';
import { Modal } from 'react-bootstrap';
import SendWhatsAppButton from '../../whatsapp/SendWhatsAppButton';

const METHOD_LABELS = { cash: 'Cash', upi: 'UPI', card: 'Card', bank_transfer: 'Bank' };

// Money the guest has paid the hotel (OTA-collected rows excluded), with the modes used.
function getGuestPaid(res) {
  const payments = res.billing?.payments;
  if (Array.isArray(payments) && payments.length > 0) {
    let total = 0;
    const methods = [];
    payments.forEach(p => {
      if (p.payment_method === 'ota_collected') return;
      const amt = parseFloat(p.amount) || 0;
      if (p.payment_type === 'refund') { total -= amt; return; }
      total += amt;
      const label = METHOD_LABELS[p.payment_method] || p.payment_method;
      if (amt > 0 && !methods.includes(label)) methods.push(label);
    });
    return { total: Math.round(total * 100) / 100, methods };
  }
  return { total: parseFloat(res.advance_paid) || 0, methods: [] };
}

export default function ListView({ reservations, loading, actionLoading, onAction, onRoomTransfer, onEditGuest, onNewGuest, currentPage, totalPages, onPageChange }) {
  const { user } = useAuth();
  const canUndoCheckout = ['admin', 'manager'].includes(user?.role);
  const [moveAdvanceRes, setMoveAdvanceRes] = useState(null);
  const [occupancyRes, setOccupancyRes] = useState(null);
  if (loading) {
    return (
      <div className="text-center p-5">
        <div className="spinner-border text-primary" role="status">
          <span className="visually-hidden">Loading...</span>
        </div>
      </div>
    );
  }

  if (!reservations || reservations.length === 0) {
    return (
      <div className="text-center p-5 text-muted">
        No reservations found.
      </div>
    );
  }

  const getNights = (checkIn, checkOut) => {
    if (!checkIn || !checkOut) return 0;
    return dayjs(checkOut).diff(dayjs(checkIn), 'day');
  };

  return (
    <>
      <div className="reservations-list">
        {reservations.map((res) => {
          const guestName = res.guest_name
            || (res.guest ? `${res.guest.first_name || ''} ${res.guest.last_name || ''}`.trim() : '')
            || 'N/A';
          const initials = getInitials(guestName);
          const roomNumber = res.room_number || res.room?.room_number || res.room?.number || 'N/A';
          const roomType = res.room_type || res.room?.type || '';
          const nights = getNights(res.check_in, res.check_out);
          // Occupancy follows the same rule as rate selection: 1 = Single, 2 = Double, 3+ = Triple
          const adults = parseInt(res.adults, 10) || 0;
          const occupancy = adults >= 3 ? { label: 'Triple', bg: '#ede9fe', color: '#6d28d9' }
            : adults === 2 ? { label: 'Double', bg: '#dbeafe', color: '#1d4ed8' }
            : adults === 1 ? { label: 'Single', bg: '#f1f5f9', color: '#475569' }
            : null;
          const isLoading = actionLoading === res.id;

          return (
            <div className="reservation-item" key={res.id}>
              <div className="reservation-avatar">{initials}</div>
              <div className="reservation-details">
                <p className="res-guest">{guestName}</p>
                <p className="res-info">
                  <span>
                    <i className="bi bi-door-open"></i> Room {roomNumber}{roomType ? ` (${capitalize(roomType)})` : ''}
                    {occupancy && (
                      <span style={{ marginLeft: 6, padding: '1px 8px', borderRadius: 10, fontSize: 11, fontWeight: 700, background: occupancy.bg, color: occupancy.color }}>
                        {occupancy.label}{res.extra_beds > 0 ? ` + ${res.extra_beds} Extra Bed${res.extra_beds > 1 ? 's' : ''}` : ''}
                      </span>
                    )}
                    {res.is_complimentary && (
                      <span title={res.discount_reason || 'Complimentary'} style={{ marginLeft: 6, padding: '1px 8px', borderRadius: 10, fontSize: 11, fontWeight: 700, background: '#d1fae5', color: '#047857' }}>
                        <i className="bi bi-gift-fill me-1"></i>COMP
                      </span>
                    )}
                    {getOtaName(res.source) && res.ota_payment === 'pay_at_hotel' && (
                      <span title="OTA booking — guest pays at the hotel" style={{ marginLeft: 6, padding: '1px 8px', borderRadius: 10, fontSize: 11, fontWeight: 700, background: '#ffedd5', color: '#c2410c' }}>
                        <i className="bi bi-cash-coin me-1"></i>{getOtaName(res.source)} · Pay at hotel
                      </span>
                    )}
                    {(() => {
                      const { total, methods } = getGuestPaid(res);
                      if (total <= 0) return null;
                      const isAdvance = ['pending', 'confirmed'].includes(res.status);
                      return (
                        <span title={isAdvance ? 'Advance collected before check-in' : 'Amount paid by the guest so far'} style={{ marginLeft: 6, padding: '1px 8px', borderRadius: 10, fontSize: 11, fontWeight: 700, background: '#dcfce7', color: '#15803d' }}>
                          <i className="bi bi-cash-stack me-1"></i>
                          {isAdvance ? 'Advance' : 'Paid'} ₹{Math.round(total).toLocaleString('en-IN')}{methods.length ? ` · ${methods.join(' + ')}` : ''}
                        </span>
                      );
                    })()}
                    {getOtaPayer(res.source, res.ota_payment) && (() => {
                      const payer = getOtaPayer(res.source, res.ota_payment);
                      const due = parseFloat(res.billing?.balance_due) || 0;
                      return (
                        <span title={`${payer} collects from the guest and pays the hotel`} style={{ marginLeft: 6, padding: '1px 8px', borderRadius: 10, fontSize: 11, fontWeight: 700, background: '#ede9fe', color: '#6d28d9' }}>
                          <i className="bi bi-building-check me-1"></i>
                          {due > 0 ? `Yet to pay from ${payer}: ₹${Math.round(due).toLocaleString('en-IN')}` : res.billing && parseFloat(res.billing.grand_total) > 0 ? `Paid by ${payer}` : `${payer} pays`}
                        </span>
                      );
                    })()}
                  </span>
                  {(res.guest_phone || res.guest?.phone) && (
                    <span><i className="bi bi-telephone"></i> {res.guest_phone || res.guest?.phone}</span>
                  )}
                  {(res.guest_email || res.guest?.email) && (
                    <span><i className="bi bi-envelope"></i> {res.guest_email || res.guest?.email}</span>
                  )}
                  {res.source && (
                    <span><i className="bi bi-globe"></i> {capitalize(res.source)}</span>
                  )}
                </p>
              </div>
              <div className="reservation-dates">
                <div className="date-range">{formatDate(res.check_in, 'MMM DD')}{res.booking_type !== 'hourly' ? ` - ${formatDate(res.check_out, 'MMM DD, YYYY')}` : ''}</div>
                <div className="nights">{res.booking_type === 'hourly'
                  ? <><i className="bi bi-clock" style={{ fontSize: 10, marginRight: 3 }}></i>{res.expected_hours || 3} Hour{(res.expected_hours || 3) !== 1 ? 's' : ''}</>
                  : <>{nights} Night{nights !== 1 ? 's' : ''}</>
                }</div>
              </div>
              <div className="reservation-status">
                <span className={`status-badge ${getStatusBadgeClass(res.status)}`}>{capitalize(res.status)}</span>
              </div>
              <div className="reservation-actions">
                {onEditGuest && res.guest && (
                  <button
                    className="btn-icon"
                    title="Edit Guest Details"
                    onClick={() => onEditGuest(res)}
                    disabled={isLoading}
                    style={{ color: '#6366f1' }}
                  >
                    <i className="bi bi-person-gear"></i>
                  </button>
                )}
                {onNewGuest && (
                  <button
                    className="btn-icon"
                    title="Add New Guest"
                    onClick={() => onNewGuest(res)}
                    disabled={isLoading}
                    style={{ color: '#10b981' }}
                  >
                    <i className="bi bi-person-plus"></i>
                  </button>
                )}
                {(res.status === 'confirmed' || res.status === 'pending') && (
                  <button
                    className="btn-icon"
                    title="Check In"
                    onClick={() => onAction(res.id, 'check_in', res)}
                    disabled={isLoading}
                  >
                    <i className="bi bi-box-arrow-in-right"></i>
                  </button>
                )}
                {['confirmed', 'pending', 'no_show'].includes(res.status) && parseFloat(res.advance_paid) > 0 && (
                  <button
                    className="btn-icon"
                    title="Move advance to another room (guest stayed in a different room)"
                    onClick={() => setMoveAdvanceRes(res)}
                    disabled={isLoading}
                    style={{ color: '#0284c7' }}
                  >
                    <i className="bi bi-arrow-right-circle"></i>
                  </button>
                )}
                {res.status === 'pending' && (
                  <button
                    className="btn-icon"
                    title="Confirm"
                    onClick={() => onAction(res.id, 'confirm')}
                    disabled={isLoading}
                  >
                    <i className="bi bi-check-circle"></i>
                  </button>
                )}
                {res.status === 'checked_in' && (
                  <button
                    className="btn-icon"
                    title="Change Room"
                    onClick={() => onRoomTransfer(res)}
                    disabled={isLoading}
                    style={{ color: '#f59e0b' }}
                  >
                    <i className="bi bi-arrow-left-right"></i>
                  </button>
                )}
                {res.group_id && ['checked_in', 'checked_out'].includes(res.status) && (
                  <button
                    className="btn-icon"
                    title="Group Invoice — one bill for all rooms"
                    onClick={() => window.open(`/billing/group/${res.group_id}/invoice`, '_blank')}
                    style={{ color: '#b45309' }}
                  >
                    <i className="bi bi-receipt-cutoff"></i>
                  </button>
                )}
                {res.status === 'checked_in' && res.booking_type !== 'hourly' && (
                  <button
                    className="btn-icon"
                    title="Change Occupancy (Single / Double / Triple)"
                    onClick={() => setOccupancyRes(res)}
                    disabled={isLoading}
                    style={{ color: '#7c3aed' }}
                  >
                    <i className="bi bi-people"></i>
                  </button>
                )}
                {res.status === 'checked_in' && (
                  <button
                    className="btn-icon"
                    title="Check Out"
                    onClick={() => onAction(res.id, 'check_out')}
                    disabled={isLoading}
                  >
                    <i className="bi bi-box-arrow-right"></i>
                  </button>
                )}
                {canUndoCheckout && res.status === 'checked_out' && res.actual_check_out
                  && dayjs().diff(dayjs(res.actual_check_out), 'hour', true) <= 48 && (
                  <button
                    className="btn-icon"
                    title="Undo Check-out (checked out by mistake)"
                    onClick={() => onAction(res.id, 'undo_check_out', res)}
                    disabled={isLoading}
                    style={{ color: '#7c3aed' }}
                  >
                    <i className="bi bi-arrow-counterclockwise"></i>
                  </button>
                )}
                {['pending', 'confirmed', 'checked_in'].includes(res.status) && (
                  <SendWhatsAppButton
                    type="booking_confirmation"
                    reservationId={res.id}
                    phone={res.guest?.phone}
                    guestName={guestName}
                  />
                )}
                {(res.status === 'pending' || res.status === 'confirmed') && (
                  <button
                    className="btn-icon"
                    title="Cancel Reservation"
                    onClick={() => onAction(res.id, 'cancel', res)}
                    disabled={isLoading}
                    style={{ color: '#dc2626' }}
                  >
                    <i className="bi bi-x-circle"></i>
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <Modal show={!!occupancyRes} onHide={() => setOccupancyRes(null)} centered>
        <Modal.Header closeButton>
          <Modal.Title style={{ fontSize: 17 }}>
            <i className="bi bi-people me-2" style={{ color: '#7c3aed' }}></i>
            Change Occupancy — Room {occupancyRes?.room?.room_number || occupancyRes?.Room?.room_number || ''}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {occupancyRes && (
            <ChangeOccupancyPanel
              reservation={occupancyRes}
              room={occupancyRes.room || occupancyRes.Room}
              onCancel={() => setOccupancyRes(null)}
              onDone={() => { setOccupancyRes(null); onPageChange(currentPage || 1); }}
            />
          )}
        </Modal.Body>
      </Modal>

      {moveAdvanceRes && (
        <MoveAdvanceModal
          reservation={moveAdvanceRes}
          onClose={() => setMoveAdvanceRes(null)}
          onDone={() => onPageChange(currentPage || 1)}
        />
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <nav className="mt-4">
          <ul className="pagination justify-content-center">
            <li className={`page-item${currentPage <= 1 ? ' disabled' : ''}`}>
              <a className="page-link" href="#" onClick={(e) => { e.preventDefault(); onPageChange(currentPage - 1); }}>Previous</a>
            </li>
            {Array.from({ length: totalPages }, (_, i) => i + 1).map((page) => (
              <li key={page} className={`page-item${currentPage === page ? ' active' : ''}`}>
                <a className="page-link" href="#" onClick={(e) => { e.preventDefault(); onPageChange(page); }}>{page}</a>
              </li>
            ))}
            <li className={`page-item${currentPage >= totalPages ? ' disabled' : ''}`}>
              <a className="page-link" href="#" onClick={(e) => { e.preventDefault(); onPageChange(currentPage + 1); }}>Next</a>
            </li>
          </ul>
        </nav>
      )}
    </>
  );
}
