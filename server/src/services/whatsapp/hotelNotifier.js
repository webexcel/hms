/**
 * Hotel events → WhatsApp messages. Each call is logged and queued by messenger.js,
 * follows the on/off switches in Settings → WhatsApp, and never throws.
 *
 * Every function takes `db` (the tenant models, e.g. req.db) plus the message data.
 */
const { queueMessage, getSettings } = require('./messenger');
const logger = require('../../utils/logger');

const guestMessage = (type) => async ({ db, guestPhone, guestId, reservationId, billingId, userId, ...data }) => {
  if (!guestPhone) return null;
  return queueMessage(db, {
    type, to: guestPhone, name: data.guestName, data, guestId, reservationId, billingId, userId,
  });
};

const notifyBookingConfirmation = guestMessage('booking_confirmation');
const notifyCheckInReminder = guestMessage('checkin_reminder');
const notifyCheckOutReminder = guestMessage('checkout_reminder');
const notifyPaymentReceipt = guestMessage('payment_receipt');
const notifyCancellation = guestMessage('cancellation');
const notifyThankYou = guestMessage('thank_you');

/** Numbers that get staff alerts: Settings → WhatsApp → staff numbers, else HOTEL_WHATSAPP_NUMBER. */
async function staffNumbers(db) {
  try {
    const s = await getSettings(db);
    if (s.staff_numbers.length) return s.staff_numbers;
  } catch (err) {
    logger.warn(`WhatsApp staff numbers unavailable: ${err.message}`);
  }
  return process.env.HOTEL_WHATSAPP_NUMBER ? [process.env.HOTEL_WHATSAPP_NUMBER] : [];
}

async function notifyStaffOtaBooking({ db, reservationId, ...data }) {
  for (const to of await staffNumbers(db)) {
    await queueMessage(db, { type: 'ota_booking_staff', to, name: 'Front desk', data, reservationId });
  }
}

async function notifyShiftHandover({ db, managementPhones, ...data }) {
  const phones = managementPhones?.length ? managementPhones : await staffNumbers(db);
  const seen = new Set();
  for (const to of phones) {
    const key = String(to).replace(/\D/g, '').slice(-10);
    if (seen.has(key)) continue;
    seen.add(key);
    await queueMessage(db, { type: 'shift_handover', to, name: 'Management', data });
  }
}

module.exports = {
  notifyBookingConfirmation,
  notifyCheckInReminder,
  notifyCheckOutReminder,
  notifyPaymentReceipt,
  notifyCancellation,
  notifyStaffOtaBooking,
  notifyThankYou,
  notifyShiftHandover,
};
