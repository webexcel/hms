import realDayjs from 'dayjs';

/**
 * The hotel's clock in the staff app. While staff enter a past day (working date, kept on the
 * server), "today" on the screens is that day. The date is remembered in this browser so it is
 * known before the first screen opens; WorkingDate.jsx keeps it in step with the server.
 */
const KEY = 'hms_working_date';

const read = () => {
  try {
    const v = localStorage.getItem(KEY) || '';
    return /^\d{4}-\d{2}-\d{2}$/.test(v) && v < realDayjs().format('YYYY-MM-DD') ? v : null;
  } catch {
    return null;
  }
};

export const workingDate = read();

/** Remember the server's working date; false if this browser can't (then don't reload for it). */
export function rememberWorkingDate(date) {
  try {
    if (date) localStorage.setItem(KEY, date);
    else localStorage.removeItem(KEY);
    return (localStorage.getItem(KEY) || null) === (date || null);
  } catch {
    return false;
  }
}

/** Now: the current time of day, on the working date when one is set */
export function now() {
  const t = new Date();
  if (workingDate) {
    const [y, m, d] = workingDate.split('-').map(Number);
    t.setFullYear(y, m - 1, d);
  }
  return t;
}

/** Drop-in for dayjs: dayjs() is the hotel's now; dayjs(value) is unchanged */
const dayjs = Object.assign(
  (...args) => (args.length === 0 || args[0] === undefined ? realDayjs(now()) : realDayjs(...args)),
  realDayjs,
);

export const today = () => dayjs().format('YYYY-MM-DD');

export default dayjs;
