/**
 * The hotel's clock.
 *
 * While staff catch up from the manual register, an admin / manager sets a past "working date"
 * (hotel_settings key `working_date`). Requests of signed-in staff then run on that date with the
 * current time of day, so check-ins, bills, payments, orders... are saved on the day they happened.
 *
 * Only staff requests are affected (middleware/auth.js). The website, webhooks, sign-in tokens, the
 * audit log and the saved time of shift / HR reports always use the real time.
 */
const { AsyncLocalStorage } = require('async_hooks');
const realDayjs = require('dayjs');

const KEY = 'working_date';
const store = new AsyncLocalStorage();

/** A usable working date (YYYY-MM-DD, before today), else null — so it ends by itself. */
const validPast = (value) => {
  const v = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || realDayjs(v).format('YYYY-MM-DD') !== v) return null;
  return v < realDayjs().format('YYYY-MM-DD') ? v : null;
};

const readWorkingDate = async (db) => {
  const row = await db.HotelSetting.findOne({ where: { key: KEY }, attributes: ['value'], raw: true });
  return validPast(row?.value);
};

const run = (workingDate, fn) => store.run({ workingDate: workingDate || null }, fn);
const workingDate = () => store.getStore()?.workingDate || null;

/** Same time of day, on the working date */
const onWorkingDate = (d) => {
  const wd = workingDate();
  const t = new Date(d);
  if (!wd) return t;
  const [y, m, day] = wd.split('-').map(Number);
  t.setFullYear(y, m - 1, day);
  return t;
};
const now = () => onWorkingDate(new Date());
const today = () => realDayjs(now()).format('YYYY-MM-DD');

/** Drop-in for dayjs: dayjs() is the hotel's now; dayjs(value) is unchanged. */
const dayjs = Object.assign(
  (...args) => (args.length === 0 || args[0] === undefined ? realDayjs(now()) : realDayjs(...args)),
  realDayjs,
);

// Records that belong to the hotel's day. Reports, audit log and tokens are left out on purpose.
const STAMPED = [
  'Reservation', 'Billing', 'BillingItem', 'Payment', 'RestaurantOrder', 'RestaurantOrderItem',
  'LaundryOrder', 'LaundryOrderItem', 'HousekeepingTask', 'CheckoutHistory', 'HrHandover',
  'OtherReceipt', 'ExpenseEntry', 'GpayTransfer', 'BankWithdrawal', 'BankDeposit', 'BanquetBooking',
];

const stamp = (row) => {
  if (!workingDate()) return;
  const created = row.constructor._timestampAttributes?.createdAt;
  if (created) row.setDataValue(created, now());
  // Payments made without a date default to the real time
  const paid = row.dataValues.payment_date;
  if (paid && realDayjs(paid).format('YYYY-MM-DD') >= realDayjs().format('YYYY-MM-DD')) {
    row.setDataValue('payment_date', onWorkingDate(paid));
  }
};

const stampModels = (models) => {
  for (const name of STAMPED) {
    const Model = models[name];
    if (!Model) continue;
    Model.addHook('beforeCreate', 'hotelClock', stamp);
    Model.addHook('beforeBulkCreate', 'hotelClock', (rows) => rows.forEach(stamp));
  }
};

module.exports = { KEY, validPast, readWorkingDate, run, workingDate, now, today, dayjs, stampModels };
