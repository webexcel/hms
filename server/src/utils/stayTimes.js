const dayjs = require('dayjs');

/**
 * 24-hour check-in policy: a nightly stay is valid for 24 hours per night from the
 * actual check-in time (e.g. in at 10:15 PM for 1 night → due out 10:15 PM next day).
 * Short-stay (hourly) bookings use their expected_checkout_time.
 * Returns a dayjs, or null when the guest hasn't checked in yet.
 */
function getDueCheckout(reservation) {
  if (!reservation) return null;
  if (reservation.booking_type === 'hourly') {
    return reservation.expected_checkout_time ? dayjs(reservation.expected_checkout_time) : null;
  }
  if (!reservation.actual_check_in) return null;
  const nights = parseInt(reservation.nights, 10)
    || Math.max(1, dayjs(reservation.check_out_date).diff(dayjs(reservation.check_in_date), 'day'));
  return dayjs(reservation.actual_check_in).add(nights, 'day');
}

const STAY_POLICY_TEXT = '24-hour check-in: each night is valid for 24 hours from the time of check-in.';

module.exports = { getDueCheckout, STAY_POLICY_TEXT };
