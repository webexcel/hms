/**
 * Pre-built message templates for hotel operations.
 * These use plain text messages (no Meta template approval needed for testing).
 * For production, create matching templates in Meta Business Manager and use sendTemplateMessage().
 */

const HOTEL = 'Hotel Udhayam International';
const PHONE = '04639-242566';
const SIGN_OFF = `Thank you,\n${HOTEL}\n${PHONE}`;
const rs = (n) => `Rs. ${(Math.round((parseFloat(n) || 0) * 100) / 100).toLocaleString('en-IN')}`;
/** Joins the lines, leaving out any that are false (details we do not have). */
const lines = (...parts) => parts.filter(x => x !== false && x !== null && x !== undefined).join('\n');

function bookingConfirmation({ guestName, reservationNumber, checkIn, checkOut, roomType, totalAmount }) {
  return lines(
    '*Booking confirmed* ✅', '',
    `Dear ${guestName},`, '',
    `Your booking at ${HOTEL}, Thiruchendur is confirmed.`, '',
    `Reservation: ${reservationNumber}`,
    `Check-in: ${checkIn}`,
    `Check-out: ${checkOut}`,
    `Room: ${roomType}`,
    `Total: ${rs(totalAmount)}`, '',
    'You can arrive at any time. Each night is valid for 24 hours from the time you check in. Please bring a valid photo ID.', '',
    SIGN_OFF,
  );
}

function checkInReminder({ guestName, reservationNumber, checkIn, roomNumber }) {
  return lines(
    '*We look forward to seeing you today* 🙏', '',
    `Dear ${guestName},`, '',
    `Your check-in at ${HOTEL} is today.`, '',
    `Reservation: ${reservationNumber}`,
    `Date: ${checkIn}`,
    roomNumber && `Room: ${roomNumber}`, '',
    'You can arrive at any time. Your stay is counted for 24 hours per night from check-in. Please bring a valid photo ID.', '',
    'Need directions or arriving late? Just reply here.', '',
    SIGN_OFF,
  );
}

function checkInWelcome({ guestName, roomNumber, dueTime }) {
  return lines(
    '*Vanakkam, and welcome!* 🙏', '',
    `Dear ${guestName},`, '',
    `Thank you for choosing ${HOTEL}. You are now checked in.`, '',
    `Room: ${roomNumber}`,
    `Check-out by: ${dueTime}`, '',
    'Send "menu" here for room service, your bill or to talk to reception.', '',
    'We wish you a pleasant stay.', '',
    `${HOTEL}\n${PHONE}`,
  );
}

function checkOutReminder({ guestName, checkOut, roomNumber, dueTime }) {
  return lines(
    '*Check-out reminder*', '',
    `Dear ${guestName},`, '',
    `Your check-out from ${HOTEL} is today.`, '',
    roomNumber && `Room: ${roomNumber}`,
    `Date: ${checkOut}`,
    `Check-out by: ${dueTime || '24 hours from your check-in time'}`, '',
    'Please settle your bill at the front desk before you leave. If you would like to stay longer, reply here and reception will confirm.', '',
    SIGN_OFF,
  );
}

function paymentReceipt({ guestName, invoiceNumber, amount, paymentMethod, balanceDue }) {
  return lines(
    '*Payment received* ✅', '',
    `Dear ${guestName},`, '',
    'We have received your payment.', '',
    `Amount: ${rs(amount)}`,
    `Paid by: ${paymentMethod}`,
    `Bill: ${invoiceNumber}`,
    balanceDue > 0 ? `Balance due: ${rs(balanceDue)}` : 'Balance due: Nil (fully paid)', '',
    SIGN_OFF,
  );
}

function cancellationNotice({ guestName, reservationNumber, checkIn, checkOut, reason }) {
  return lines(
    '*Booking cancelled*', '',
    `Dear ${guestName},`, '',
    `Your booking at ${HOTEL} has been cancelled.`, '',
    `Reservation: ${reservationNumber}`,
    `Dates: ${checkIn} to ${checkOut}`,
    reason && `Reason: ${reason}`, '',
    'If this is a mistake, please reply here or call us straight away.', '',
    SIGN_OFF,
  );
}

function otaBookingStaffAlert({ reservationNumber, guestName, channelName, checkIn, checkOut, roomNumber, totalAmount }) {
  return `🔔 *New OTA Booking*

A booking was received from *${channelName}*

📋 *Reservation:* ${reservationNumber}
👤 *Guest:* ${guestName}
📅 *Check-in:* ${checkIn}
📅 *Check-out:* ${checkOut}
🚪 *Room:* ${roomNumber}
💰 *Amount:* ₹${totalAmount}

Booking auto-confirmed in PMS.`;
}

function thankYouAfterCheckout({ guestName, reservationNumber }) {
  return lines(
    '*Thank you for staying with us* 🙏', '',
    `Dear ${guestName},`, '',
    `You are now checked out of ${HOTEL} (reservation ${reservationNumber}). We hope you had a comfortable stay.`, '',
    'If you left anything behind or have a question about your bill, just reply here.', '',
    'We would be glad to welcome you again.', '',
    `${HOTEL}\n${PHONE}`,
  );
}

function housekeepingAlert({ roomNumber, taskType, priority, notes }) {
  return `🧹 *Housekeeping Task*

🚪 *Room:* ${roomNumber}
📋 *Task:* ${taskType}
⚡ *Priority:* ${priority}
${notes ? `📝 *Notes:* ${notes}` : ''}

Please attend to this at the earliest.`;
}

function shiftHandoverReport({
  outgoingStaffName, incomingStaffName, shiftDate, shift,
  cashInHand, totalCollections, pendingCheckouts, pendingCheckins,
  occupiedRooms, totalRooms, outstandingBills, outstandingAmount,
  tasksPending, notes,
}) {
  const occupancyPct = totalRooms > 0 ? Math.round((occupiedRooms / totalRooms) * 100) : 0;
  const shiftLabel = shift ? shift.charAt(0).toUpperCase() + shift.slice(1) : 'N/A';

  let msg = `📋 *Shift Handover Report*
━━━━━━━━━━━━━━━━━━━

👤 *Outgoing:* ${outgoingStaffName}
👤 *Incoming:* ${incomingStaffName || 'Awaiting acceptance'}
📅 *Date:* ${shiftDate}
⏰ *Shift:* ${shiftLabel}

💰 *Financial Summary*
├ Cash in Hand: ₹${cashInHand || 0}
├ Total Collections: ₹${totalCollections || 0}
├ Outstanding Bills: ${outstandingBills || 0} (₹${outstandingAmount || 0})

🏨 *Occupancy*
├ Occupied: ${occupiedRooms}/${totalRooms} rooms (${occupancyPct}%)
├ Pending Check-ins: ${pendingCheckins || 0}
├ Pending Check-outs: ${pendingCheckouts || 0}`;

  if (tasksPending && tasksPending.length > 0) {
    msg += `\n\n📝 *Pending Tasks (${tasksPending.length})*`;
    tasksPending.slice(0, 5).forEach((task, i) => {
      const label = typeof task === 'string' ? task : (task.description || task.title || JSON.stringify(task));
      msg += `\n${i + 1}. ${label}`;
    });
    if (tasksPending.length > 5) {
      msg += `\n   ...and ${tasksPending.length - 5} more`;
    }
  }

  if (notes) {
    msg += `\n\n🗒️ *Notes:* ${notes}`;
  }

  msg += `\n\n━━━━━━━━━━━━━━━━━━━
_Udhayam International PMS_`;

  return msg;
}

module.exports = {
  bookingConfirmation,
  checkInReminder,
  checkInWelcome,
  checkOutReminder,
  paymentReceipt,
  cancellationNotice,
  otaBookingStaffAlert,
  thankYouAfterCheckout,
  housekeepingAlert,
  shiftHandoverReport,
};
