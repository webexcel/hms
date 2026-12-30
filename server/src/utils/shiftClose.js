const dayjs = require('dayjs');

// Which saved Format A / Format B reports really close the running period.
//
// A report saved on its own day closes the period. A report saved the NEXT day for the previous
// date (a night shift closed after midnight) is a "late close": it also closes the period, as long
// as no later shift/day had already been saved before it. Anything else saved for a past date is a
// backfill (history entered afterwards) and does not end the current period.

const SHIFT_ORDER = { morning: 1, shift_1: 1, afternoon: 2, shift_2: 2, night: 3 };
const ymd = (d) => dayjs(d).format('YYYY-MM-DD');
const createdOf = (r) => r.created_at || r.createdAt;
const faKey = (h) => `${ymd(h.shift_date)}#${SHIFT_ORDER[h.shift] || 0}`;

const today = () => dayjs().format('YYYY-MM-DD');
const yesterday = () => dayjs().subtract(1, 'day').format('YYYY-MM-DD');

// h = a Format A report; all = Format A reports to compare against (any order)
const isRealFaClose = (h, all) => {
  const created = createdOf(h);
  if (!h.shift_date || !created) return true;
  const lag = dayjs(ymd(created)).diff(dayjs(ymd(h.shift_date)), 'day');
  if (lag <= 0) return true;
  if (lag > 1) return false;
  const key = faKey(h);
  return !all.some((g) => g.id !== h.id && createdOf(g) && new Date(createdOf(g)) < new Date(created) && faKey(g) > key);
};

// r = a Format B report; all = Format B reports to compare against
const isRealFbClose = (r, all) => {
  const created = createdOf(r);
  if (!r.report_date || !created) return true;
  const lag = dayjs(ymd(created)).diff(dayjs(ymd(r.report_date)), 'day');
  if (lag <= 0) return true;
  if (lag > 1) return false;
  const day = ymd(r.report_date);
  return !all.some((g) => g.id !== r.id && createdOf(g) && new Date(createdOf(g)) < new Date(created) && ymd(g.report_date) > day);
};

// A Format B late close covers its whole day; the next period starts at the following midnight
// (entries dated the next day but made before the late close belong to the next day's report).
const fbPeriodStartAfter = (r) => {
  const created = new Date(createdOf(r));
  const nextDay = dayjs(ymd(r.report_date)).add(1, 'day').startOf('day').toDate();
  return created > nextDay ? nextDay : created;
};

// Format A: the next period starts when the last report was saved. A late close (saved the next day)
// starts it earlier — entries typed in on a working date carry that day's time, not the save time.
// Money the late close already counted is tagged with it, so it isn't counted twice.
const faPeriodStartAfter = (h) => {
  const created = new Date(createdOf(h));
  if (!h.shift_date || ymd(created) <= ymd(h.shift_date)) return created;
  const lastShift = (SHIFT_ORDER[h.shift] || 0) >= 2;
  const from = dayjs(ymd(h.shift_date)).add(lastShift ? 1 : 0, 'day').startOf('day').toDate();
  return from < created ? from : created;
};

module.exports = { faPeriodStartAfter, SHIFT_ORDER, faKey, isRealFaClose, isRealFbClose, fbPeriodStartAfter, today, yesterday, ymd };
