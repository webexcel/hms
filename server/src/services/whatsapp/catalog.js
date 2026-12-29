/**
 * Every WhatsApp message the hotel sends.
 *
 * For each type:
 *  - text(data):   the plain-text message (used when no Meta template is set; it only
 *                  reaches people who messaged the hotel in the last 24 hours)
 *  - params(data): values for an approved Meta template's {{1}}, {{2}}, … in that order
 *  - suggested:    template body to submit in Meta (category Utility) — its {{n}} match params()
 */
const t = require('./templates/hotelMessages');

const HOTEL = 'Hotel Udhayam International';
const inr = (n) => `Rs. ${Math.round((parseFloat(n) || 0) * 100) / 100}`;

const CATALOG = {
  booking_confirmation: {
    label: 'Booking confirmation',
    audience: 'guest',
    when: 'A reservation is made (desk, walk-in or OTA)',
    text: (d) => t.bookingConfirmation(d),
    params: (d) => [d.guestName, d.reservationNumber, d.checkIn, d.checkOut, d.roomType, inr(d.totalAmount)],
    suggested: `Dear {{1}}, your booking at ${HOTEL} is confirmed.\n\nReservation: {{2}}\nCheck-in: {{3}}\nCheck-out: {{4}}\nRoom: {{5}}\nTotal: {{6}}\n\nYou can arrive at any time. Each night is valid for 24 hours from the time you check in. Please bring a valid photo ID.`,
  },
  checkin_reminder: {
    label: 'Check-in reminder',
    audience: 'guest',
    when: '8:00 AM on the arrival day',
    text: (d) => t.checkInReminder(d),
    params: (d) => [d.guestName, d.reservationNumber, d.checkIn, d.roomNumber || 'Will be assigned at the desk'],
    suggested: `Dear {{1}}, this is a reminder that your check-in at ${HOTEL} is today.\n\nReservation: {{2}}\nDate: {{3}}\nRoom: {{4}}\n\nYou can arrive at any time. Your stay is counted for 24 hours per night from check-in. Please bring a valid photo ID.`,
  },
  checkin_welcome: {
    label: 'Welcome at check-in',
    audience: 'guest',
    when: 'A guest is checked in (one message for a group)',
    text: (d) => t.checkInWelcome(d),
    params: (d) => [d.guestName, d.roomNumber, d.dueTime],
    suggested: `Dear {{1}}, welcome to ${HOTEL}. You are now checked in.\n\nRoom: {{2}}\nCheck-out by: {{3}}\n\nReply "menu" to this message for room service, your bill or to talk to reception.`,
  },
  checkout_reminder: {
    label: 'Check-out reminder',
    audience: 'guest',
    when: '8:05 AM on the departure day',
    text: (d) => t.checkOutReminder(d),
    params: (d) => [d.guestName, d.roomNumber || '-', d.checkOut, d.dueTime || '24 hours from your check-in time'],
    suggested: `Dear {{1}}, your check-out from ${HOTEL} (Room {{2}}) is today, {{3}}.\n\nPlease check out by {{4}} and settle your bill at the front desk before you leave. If you would like to stay longer, reply here and reception will confirm.`,
  },
  payment_receipt: {
    label: 'Payment receipt',
    audience: 'guest',
    when: 'A payment is recorded on a bill',
    text: (d) => t.paymentReceipt(d),
    params: (d) => [d.guestName, inr(d.amount), d.invoiceNumber, d.paymentMethod, d.balanceDue > 0 ? inr(d.balanceDue) : 'Nil (fully paid)'],
    suggested: `Dear {{1}}, we have received your payment of {{2}} at ${HOTEL}.\n\nBill: {{3}}\nPaid by: {{4}}\nBalance due: {{5}}\n\nThank you.`,
  },
  bill_summary: {
    label: 'Bill summary',
    audience: 'guest',
    when: 'Staff press "Send on WhatsApp" on a bill',
    text: (d) => `🧾 *Your Bill — ${HOTEL}*\n\nDear ${d.guestName},\n\n🧾 *Bill:* ${d.invoiceNumber}\n💰 *Total:* ${inr(d.total)}\n✅ *Paid:* ${inr(d.paid)}\n${d.balance > 0 ? `⚠️ *Balance Due:* ${inr(d.balance)}` : '✅ *Fully Paid*'}\n\nThank you! 🙏`,
    params: (d) => [d.guestName, d.invoiceNumber, inr(d.total), inr(d.paid), d.balance > 0 ? inr(d.balance) : 'Nil (fully paid)'],
    suggested: `Dear {{1}}, here is your bill from ${HOTEL}.\n\nBill: {{2}}\nTotal: {{3}}\nPaid: {{4}}\nBalance due: {{5}}\n\nThank you.`,
  },
  cancellation: {
    label: 'Cancellation notice',
    audience: 'guest',
    when: 'A reservation is cancelled',
    text: (d) => t.cancellationNotice(d),
    params: (d) => [d.guestName, d.reservationNumber, d.checkIn, d.checkOut],
    suggested: `Dear {{1}}, your reservation {{2}} at ${HOTEL} for {{3}} to {{4}} has been cancelled.\n\nIf this is a mistake, please reply here or call us straight away.`,
  },
  thank_you: {
    label: 'Thank you after check-out',
    audience: 'guest',
    when: 'A guest checks out',
    text: (d) => t.thankYouAfterCheckout(d),
    params: (d) => [d.guestName, d.reservationNumber],
    suggested: `Dear {{1}}, thank you for staying at ${HOTEL}. You are now checked out (reservation {{2}}).\n\nIf you left anything behind or have a question about your bill, just reply here.`,
  },
  ota_booking_staff: {
    label: 'New OTA booking (to staff)',
    audience: 'staff',
    when: 'A booking arrives from an OTA',
    text: (d) => t.otaBookingStaffAlert(d),
    params: (d) => [d.channelName, d.reservationNumber, d.guestName, d.checkIn, d.checkOut, d.roomNumber || '-', inr(d.totalAmount)],
    suggested: `New booking from {{1}}.\n\nReservation: {{2}}\nGuest: {{3}}\nCheck-in: {{4}}\nCheck-out: {{5}}\nRoom: {{6}}\nAmount: {{7}}`,
  },
  shift_handover: {
    label: 'Shift handover report (to managers)',
    audience: 'staff',
    when: 'A shift handover is saved',
    text: (d) => t.shiftHandoverReport(d),
    params: (d) => [
      d.shiftDate,
      d.shift ? d.shift.charAt(0).toUpperCase() + d.shift.slice(1) : '-',
      d.outgoingStaffName,
      d.incomingStaffName || 'Awaiting acceptance',
      inr(d.cashInHand),
      inr(d.totalCollections),
      `${d.occupiedRooms || 0}/${d.totalRooms || 0}`,
      String(d.pendingCheckins || 0),
      String(d.pendingCheckouts || 0),
      `${d.outstandingBills || 0} (${inr(d.outstandingAmount)})`,
    ],
    suggested: `Shift handover {{1}} ({{2}} shift)\n\nOutgoing: {{3}}\nIncoming: {{4}}\nCash in hand: {{5}}\nCollections: {{6}}\nOccupied rooms: {{7}}\nPending check-ins: {{8}}\nPending check-outs: {{9}}\nOutstanding bills: {{10}}`,
  },
  chat_reply: {
    label: 'Reply to guest',
    audience: 'guest',
    when: 'Staff reply in the Chats tab',
    hidden: true,
    text: (d) => d.text,
    params: () => [],
  },
  auto_menu: {
    label: 'Welcome menu',
    audience: 'guest',
    when: 'A guest starts a chat or types "menu"',
    hidden: true,
    text: () => `Welcome to ${HOTEL}! How can we help you?\n\nChoose an option below, or type your question.`,
    params: () => [],
    // WhatsApp allows at most 3 buttons, 20 characters each
    buttons: [
      { id: 'menu_service', title: 'Room service' },
      { id: 'menu_bill', title: 'My bill' },
      { id: 'menu_reception', title: 'Talk to reception' },
    ],
  },
  auto_welcome: {
    label: 'Website welcome',
    audience: 'guest',
    when: 'Someone writes from the WhatsApp button on the website',
    hidden: true,
    text: () => [
      `Vanakkam! Welcome to ${HOTEL}, Thiruchendur. 🙏`,
      '',
      'Thank you for contacting us. To book a room, please tell us:',
      '• Check-in and check-out dates',
      '• Number of guests',
      '• Number of rooms',
      '',
      'For anything else, just type your question. Our reception team will reply here.',
      '',
      'To speak to us, call 04639-242566.',
    ].join('\n'),
    params: () => [],
  },
  auto_answer: {
    label: 'Automatic answer',
    audience: 'guest',
    when: 'A guest picks a menu option',
    hidden: true,
    text: (d) => d.text,
    params: () => [],
  },
  test: {
    label: 'Test message',
    audience: 'staff',
    when: 'Settings → WhatsApp → Send test',
    hidden: true,
    text: () => `✅ Test message from ${HOTEL} PMS. WhatsApp is working.`,
    params: () => [],
    // Every WhatsApp Business account has Meta's pre-approved "hello_world" template
    fixedTemplate: { name: 'hello_world', language: 'en_US' },
  },
};

/** Meta rejects template values that are empty, contain new lines/tabs or long runs of spaces. */
function cleanParam(v) {
  const s = String(v ?? '').replace(/[\r\n\t]+/g, ' ').replace(/ {4,}/g, '   ').trim();
  return (s || '-').slice(0, 1000);
}

module.exports = { CATALOG, cleanParam };
