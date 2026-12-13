export const EVENT_TYPES = [
  { value: 'wedding', label: 'Wedding / Reception' },
  { value: 'engagement', label: 'Engagement' },
  { value: 'birthday', label: 'Birthday Party' },
  { value: 'corporate', label: 'Corporate Event' },
  { value: 'conference', label: 'Conference / Seminar' },
  { value: 'other', label: 'Other' },
];
export const PAY_METHODS = [
  { value: 'cash', label: 'Cash' },
  { value: 'upi', label: 'UPI' },
  { value: 'card', label: 'Card' },
  { value: 'bank_transfer', label: 'Bank Transfer' },
];

export const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
export const eventLabel = (v) => EVENT_TYPES.find(e => e.value === v)?.label || v || '';
export const sessionOf = (config, key) => (config?.sessions || []).find(s => s.key === key);
export const sessionLabel = (config, key) => sessionOf(config, key)?.label || key;

// Same rounding as the server's bill: GST on top, grand total rounded up to the rupee
export const estimateTotal = (config, amounts) => {
  const sub = amounts.reduce((s, a) => s + (parseFloat(a) || 0), 0);
  const gst = sub * (parseFloat(config?.gst_rate) || 0) / 100;
  const total = sub > 0 ? Math.ceil(Math.round((sub + gst) * 100) / 100 - 0.10) : 0;
  return { sub, gst, total };
};

// Does a new booking in `key` clash with what is already booked that day?
export const sessionTaken = (config, dayBookings, key, exceptId) => {
  const s = sessionOf(config, key) || { key };
  return dayBookings.find(b => b.id !== exceptId && b.status !== 'cancelled' && (() => {
    const o = sessionOf(config, b.session) || { key: b.session };
    return o.key === s.key || !!o.full_day || !!s.full_day;
  })());
};

export const STATUS_STYLE = {
  booked: { bg: '#fef9c3', fg: '#854d0e', label: 'Booked' },
  completed: { bg: '#dcfce7', fg: '#166534', label: 'Done' },
  cancelled: { bg: '#f3f4f6', fg: '#6b7280', label: 'Cancelled' },
};
