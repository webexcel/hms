import dayjs from './clock';

/**
 * 24-hour check-in policy: each night is valid for 24 hours from the actual check-in time
 * (in at 10:15 PM for 1 night → due out 10:15 PM next day). Short stays use expected_checkout_time.
 * Returns a dayjs, or null if the guest hasn't checked in.
 */
export function getDueCheckout(res) {
  if (!res) return null;
  if (res.due_checkout_at) return dayjs(res.due_checkout_at);
  if (res.booking_type === 'hourly') return res.expected_checkout_time ? dayjs(res.expected_checkout_time) : null;
  if (!res.actual_check_in) return null;
  const nights = parseInt(res.nights, 10)
    || Math.max(1, dayjs(res.check_out_date).diff(dayjs(res.check_in_date), 'day'));
  return dayjs(res.actual_check_in).add(nights, 'day');
}

/** "10:15 PM" if due today, "Tomorrow 10:15 PM", otherwise "14 Dec 10:15 PM" */
export function formatDue(due) {
  if (!due) return '';
  const today = dayjs().startOf('day');
  if (due.isSame(today, 'day')) return due.format('hh:mm A');
  if (due.isSame(today.add(1, 'day'), 'day')) return `Tomorrow ${due.format('hh:mm A')}`;
  return due.format('DD MMM hh:mm A');
}
