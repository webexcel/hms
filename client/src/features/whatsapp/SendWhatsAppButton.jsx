import { useState } from 'react';
import { Modal } from 'react-bootstrap';
import toast from 'react-hot-toast';
import { useApi } from '../../hooks/useApi';
import useWhatsAppStatus from './useWhatsAppStatus';

const LABELS = {
  booking_confirmation: 'booking confirmation',
  bill_summary: 'bill',
};

/**
 * Sends a booking confirmation or bill to the guest on WhatsApp.
 * Hidden when WhatsApp is not connected on the server.
 * variant: 'icon' (reservation list) | 'button' (invoice bar)
 */
export default function SendWhatsAppButton({ type, reservationId, billingId, phone, guestName, variant = 'icon', className }) {
  const { connected } = useWhatsAppStatus();
  const { post } = useApi();
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState('');
  const [sending, setSending] = useState(false);

  if (!connected) return null;

  const show = () => { setTo(phone || ''); setOpen(true); };
  const send = async () => {
    setSending(true);
    try {
      await post('/whatsapp/send', { type, reservation_id: reservationId, billing_id: billingId, phone: to.trim() || undefined });
      toast.success('Sent to WhatsApp queue — see WhatsApp Messages for delivery');
      setOpen(false);
    } catch { /* toast shown by useApi */ }
    setSending(false);
  };

  return (
    <>
      {variant === 'icon' ? (
        <button className="btn-icon" title={`Send ${LABELS[type]} on WhatsApp`} onClick={show} style={{ color: '#16a34a' }}>
          <i className="bi bi-whatsapp"></i>
        </button>
      ) : (
        <button className={className || 'btn btn-success btn-sm me-2'} onClick={show}>
          <i className="bi bi-whatsapp me-1"></i> Send on WhatsApp
        </button>
      )}

      <Modal show={open} onHide={() => setOpen(false)} centered size="sm">
        <Modal.Header closeButton>
          <Modal.Title style={{ fontSize: 16 }}><i className="bi bi-whatsapp me-2" style={{ color: '#16a34a' }}></i>Send {LABELS[type]}</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {guestName && <div className="mb-2" style={{ fontSize: 13 }}>To <strong>{guestName}</strong></div>}
          <label className="form-label" style={{ fontSize: 12, fontWeight: 600 }}>Mobile number</label>
          <input className="form-control" value={to} onChange={e => setTo(e.target.value)} placeholder="10-digit mobile" autoFocus
            onKeyDown={e => { if (e.key === 'Enter') send(); }} />
          <small className="text-muted">Indian numbers get +91 added. Foreign numbers: start with + and the country code.</small>
        </Modal.Body>
        <Modal.Footer>
          <button className="btn btn-light btn-sm" onClick={() => setOpen(false)}>Cancel</button>
          <button className="btn btn-success btn-sm" onClick={send} disabled={sending || !to.trim()}>
            {sending ? 'Sending…' : 'Send'}
          </button>
        </Modal.Footer>
      </Modal>
    </>
  );
}
