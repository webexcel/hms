const { Op } = require('sequelize');
const { recalculateBillingTotals, derivePaymentStatus } = require('../utils/billingUtils');
const { logAudit } = require('../utils/auditLogger');

// ─── Hall settings (stored as JSON in hotel_settings.banquet_config) ────────
const CONFIG_KEY = 'banquet_config';
const DEFAULT_CONFIG = {
  hall_name: 'Banquet Hall',
  capacity: 200,
  gst_rate: 18,
  sac_code: '997212',
  sessions: [
    { key: 'morning', label: 'Morning', time: '9 AM - 1 PM', rate: 15000 },
    { key: 'afternoon', label: 'Afternoon', time: '2 PM - 6 PM', rate: 15000 },
    { key: 'evening', label: 'Evening', time: '7 PM - 11 PM', rate: 20000 },
    { key: 'fullday', label: 'Full Day', time: '9 AM - 11 PM', rate: 45000, full_day: true },
  ],
  extras: [
    { name: 'Decoration (Basic)', rate: 5000 },
    { name: 'Decoration (Premium)', rate: 15000 },
    { name: 'Sound System', rate: 3000 },
    { name: 'Projector & Screen', rate: 2000 },
  ],
};
const METHODS = ['cash', 'card', 'upi', 'bank_transfer'];
const HALL_PREFIX = 'Hall Rent';

const r2 = (n) => Math.round((parseFloat(n) || 0) * 100) / 100;
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const fmtDate = (d) => { const [y, m, dd] = String(d).slice(0, 10).split('-'); return `${dd}-${m}-${y}`; };

async function loadConfig(db) {
  const row = db.HotelSetting ? await db.HotelSetting.findOne({ where: { key: CONFIG_KEY } }) : null;
  if (!row || !row.value) return { ...DEFAULT_CONFIG };
  try {
    return { ...DEFAULT_CONFIG, ...JSON.parse(row.value) };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

const findSession = (config, key) => (config.sessions || []).find(s => s.key === key);
// Full day blocks every session that day; any other session blocks itself and Full Day.
const clashes = (a, b) => a.key === b.key || !!a.full_day || !!b.full_day;

async function findClash(db, config, eventDate, sessionKey, exceptId) {
  const sess = findSession(config, sessionKey) || { key: sessionKey };
  const sameDay = await db.BanquetBooking.findAll({
    where: { event_date: eventDate, status: { [Op.ne]: 'cancelled' }, ...(exceptId ? { id: { [Op.ne]: exceptId } } : {}) },
  });
  return sameDay.find(b => clashes(sess, findSession(config, b.session) || { key: b.session })) || null;
}

const hallLine = (config, sess, rate) => ({
  item_type: 'service',
  description: `${HALL_PREFIX} - ${config.hall_name} - ${sess.label}${sess.time ? ` (${sess.time})` : ''}`,
  quantity: 1,
  unit_price: r2(rate),
  amount: r2(rate),
  gst_rate: parseFloat(config.gst_rate) || 0,
  hsn_code: config.sac_code || '',
});

const extraLine = (config, ex) => {
  const qty = Math.max(1, parseInt(ex.quantity) || 1);
  const rate = r2(ex.rate);
  return {
    item_type: 'service',
    description: String(ex.name || 'Extra').trim().slice(0, 200),
    quantity: qty,
    unit_price: rate,
    amount: r2(qty * rate),
    gst_rate: parseFloat(config.gst_rate) || 0,
    hsn_code: config.sac_code || '',
  };
};

async function findOrCreateGuest(db, { customer_name, phone, company_name, gstin: rawGstin }, transaction) {
  const { Guest } = db;
  const gstin = rawGstin ? String(rawGstin).trim().toUpperCase() : null;
  let guest = await Guest.findOne({ where: { phone }, transaction });
  if (!guest) {
    const parts = String(customer_name).trim().split(/\s+/);
    const first = parts.shift();
    guest = await Guest.create({
      first_name: first,
      last_name: parts.join(' ') || '',
      phone,
      company_name: company_name || null,
      gstin: gstin || null,
    }, { transaction });
  } else if ((gstin && !guest.gstin) || (company_name && !guest.company_name)) {
    await guest.update({ gstin: guest.gstin || gstin || null, company_name: guest.company_name || company_name || null }, { transaction });
  }
  return guest;
}

async function loadBooking(db, id) {
  const { BanquetBooking, Billing, BillingItem, Payment, User } = db;
  return BanquetBooking.findByPk(id, {
    include: [
      { model: Billing, as: 'billing', include: [{ model: BillingItem, as: 'items' }, { model: Payment, as: 'payments' }] },
      { model: User, as: 'creator', attributes: ['id', 'full_name', 'username'], required: false },
    ],
    order: [[{ model: Billing, as: 'billing' }, { model: BillingItem, as: 'items' }, 'id', 'ASC']],
  });
}

/**
 * Negotiated final amount (incl. GST): put the difference from the list price on the bill as a
 * pre-GST discount so the grand total lands exactly on `agreed`. Empty / 0 clears it.
 */
async function applyAgreedTotal(BillingItem, billing, agreedRaw, transaction) {
  const opts = transaction ? { transaction } : {};
  const agreed = Math.round(parseFloat(agreedRaw) || 0);
  if (!(agreed > 0)) {
    await recalculateBillingTotals(billing, BillingItem, { ...opts, discountAmount: 0 });
    return billing;
  }
  await recalculateBillingTotals(billing, BillingItem, { ...opts, discountAmount: 0 });
  const listTotal = parseFloat(billing.grand_total) || 0;
  if (agreed > listTotal) throw bad(`Agreed total ₹${agreed} is more than the bill ₹${listTotal} — raise the rates on the bill instead`);
  if (agreed === listTotal) return billing;
  const sub = parseFloat(billing.subtotal) || 0;
  const gstFactor = 1 + ((parseFloat(billing.cgst_amount) || 0) + (parseFloat(billing.sgst_amount) || 0)) / (sub || 1);
  let disc = r2(sub - Math.floor((agreed / gstFactor) * 100) / 100);
  for (let i = 0; i < 6; i++) {
    await recalculateBillingTotals(billing, BillingItem, { ...opts, discountAmount: Math.min(Math.max(disc, 0), sub) });
    const got = parseFloat(billing.grand_total) || 0;
    if (got === agreed) break;
    disc = r2(disc + (got > agreed ? 0.01 : -0.01) * Math.max(1, Math.abs(got - agreed) * 50));
  }
  return billing;
}

const sendError = (res, next, error) => (error.status ? res.status(error.status).json({ message: error.message }) : next(error));

// GET /config
const getConfig = async (req, res, next) => {
  try {
    res.json(await loadConfig(req.db));
  } catch (error) { next(error); }
};

// PUT /config (admin)
const saveConfig = async (req, res, next) => {
  try {
    const b = req.body || {};
    const sessions = (Array.isArray(b.sessions) ? b.sessions : [])
      .filter(s => s && String(s.label || '').trim())
      .map((s, i) => ({
        key: String(s.key || s.label).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 20) || `s${i + 1}`,
        label: String(s.label).trim().slice(0, 40),
        time: String(s.time || '').trim().slice(0, 40),
        rate: r2(s.rate),
        ...(s.full_day ? { full_day: true } : {}),
      }));
    if (!sessions.length) return res.status(400).json({ message: 'Add at least one session' });
    if (new Set(sessions.map(s => s.key)).size !== sessions.length) return res.status(400).json({ message: 'Two sessions have the same name' });
    const config = {
      hall_name: String(b.hall_name || DEFAULT_CONFIG.hall_name).trim().slice(0, 60),
      capacity: Math.max(0, parseInt(b.capacity) || 0),
      gst_rate: Math.min(28, Math.max(0, parseFloat(b.gst_rate) || 0)),
      sac_code: String(b.sac_code || '').trim().slice(0, 10),
      sessions,
      extras: (Array.isArray(b.extras) ? b.extras : [])
        .filter(e => e && String(e.name || '').trim())
        .map(e => ({ name: String(e.name).trim().slice(0, 60), rate: r2(e.rate) })),
    };
    const { HotelSetting } = req.db;
    const row = await HotelSetting.findOne({ where: { key: CONFIG_KEY } });
    if (row) await row.update({ value: JSON.stringify(config), category: 'banquet' });
    else await HotelSetting.create({ key: CONFIG_KEY, value: JSON.stringify(config), category: 'banquet' });
    res.json({ message: 'Banquet hall settings saved', config });
  } catch (error) { next(error); }
};

// GET /?from&to&status
const list = async (req, res, next) => {
  try {
    const { BanquetBooking, Billing } = req.db;
    const { from, to, status } = req.query;
    const where = {};
    if (from || to) {
      where.event_date = {};
      if (from) where.event_date[Op.gte] = from;
      if (to) where.event_date[Op.lte] = to;
    }
    if (status && status !== 'all') where.status = status;
    const rows = await BanquetBooking.findAll({
      where,
      include: [{ model: Billing, as: 'billing', attributes: ['id', 'invoice_number', 'grand_total', 'paid_amount', 'balance_due', 'payment_status'] }],
      order: [['event_date', 'ASC'], ['id', 'ASC']],
    });
    res.json({ bookings: rows });
  } catch (error) { next(error); }
};

// GET /:id
const getById = async (req, res, next) => {
  try {
    const booking = await loadBooking(req.db, req.params.id);
    if (!booking) return res.status(404).json({ message: 'Banquet booking not found' });
    res.json(booking);
  } catch (error) { next(error); }
};

// POST / — book the hall, create its bill, record the advance
const create = async (req, res, next) => {
  const db = req.db;
  const { sequelize, BanquetBooking, Billing, BillingItem, Payment } = db;
  const b = req.body || {};
  let t;
  try {
    const config = await loadConfig(db);
    const customer_name = String(b.customer_name || '').trim();
    const phone = String(b.phone || '').trim();
    if (!customer_name) throw bad('Enter the customer name');
    if (!/^[0-9+\-\s]{6,20}$/.test(phone)) throw bad('Enter a valid contact number');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.event_date || ''))) throw bad('Pick the event date');
    if (b.event_date < istToday()) throw bad('Event date is in the past');
    const sess = findSession(config, b.session);
    if (!sess) throw bad('Pick a session');
    const hallRate = b.hall_rate != null && b.hall_rate !== '' ? r2(b.hall_rate) : r2(sess.rate);
    if (hallRate < 0) throw bad('Hall rate cannot be negative');
    const extras = (Array.isArray(b.extras) ? b.extras : []).filter(e => e && String(e.name || '').trim() && r2(e.rate) > 0);
    const advance = r2(b.advance_amount);
    if (advance < 0) throw bad('Advance cannot be negative');
    if (advance > 0 && !METHODS.includes(b.payment_method)) throw bad('Pick how the advance was paid');

    const clash = await findClash(db, config, b.event_date, sess.key);
    if (clash) throw bad(`Hall is already booked on ${fmtDate(b.event_date)} (${(findSession(config, clash.session) || {}).label || clash.session}) for ${clash.customer_name} — ${clash.booking_number}`);

    t = await sequelize.transaction();
    const guest = await findOrCreateGuest(db, { customer_name, phone, company_name: b.company_name, gstin: b.gstin }, t);
    const notesParts = [b.notes && String(b.notes).trim(), String(b.rate_reason || '').trim() ? `Rate note: ${String(b.rate_reason).trim()}` : null].filter(Boolean);
    const booking = await BanquetBooking.create({
      event_date: b.event_date,
      session: sess.key,
      event_type: b.event_type || null,
      customer_name,
      phone,
      company_name: b.company_name || null,
      gstin: b.gstin ? String(b.gstin).trim().toUpperCase() : null,
      expected_guests: parseInt(b.expected_guests) || null,
      notes: notesParts.join('\n') || null,
      guest_id: guest.id,
      created_by: req.user?.id || null,
    }, { transaction: t });
    const number = `BQ-${String(booking.id).padStart(4, '0')}`;

    const billing = await Billing.create({
      invoice_number: number,
      reservation_id: null,
      guest_id: guest.id,
      due_date: b.event_date,
      gst_bill_number: b.gstin ? 'GST' : null,
      notes: `Banquet ${number} - ${fmtDate(b.event_date)} ${sess.label}`,
    }, { transaction: t });
    const today = istToday();
    await BillingItem.create({ billing_id: billing.id, date: today, ...hallLine(config, sess, hallRate) }, { transaction: t });
    for (const ex of extras) await BillingItem.create({ billing_id: billing.id, date: today, ...extraLine(config, ex) }, { transaction: t });
    await recalculateBillingTotals(billing, BillingItem, { transaction: t });
    if (b.agreed_total != null && b.agreed_total !== '') await applyAgreedTotal(BillingItem, billing, b.agreed_total, t);

    if (advance > 0) {
      if (advance > parseFloat(billing.grand_total)) throw bad(`Advance ₹${advance} is more than the total ₹${billing.grand_total}`);
      await Payment.create({
        billing_id: billing.id,
        amount: advance,
        payment_type: 'payment',
        payment_method: b.payment_method,
        transaction_ref: b.transaction_ref || null,
        received_by: req.user?.id || null,
        notes: `Banquet advance - ${number}`,
      }, { transaction: t });
      const paid = advance;
      await billing.update({ paid_amount: paid, balance_due: r2(parseFloat(billing.grand_total) - paid), payment_status: derivePaymentStatus(paid, parseFloat(billing.grand_total)) }, { transaction: t });
    }
    await booking.update({ booking_number: number, billing_id: billing.id }, { transaction: t });
    await t.commit();
    t = null;

    if (db.AuditLog) {
      logAudit(db.AuditLog, {
        action: 'banquet_book', entity_type: 'BanquetBooking', entity_id: booking.id,
        user_id: req.user?.id, ip_address: req.ip,
        new_values: { number, event_date: b.event_date, session: sess.key, hall_rate: hallRate, advance },
      }).catch(() => {});
    }
    res.status(201).json({
      message: `Hall booked: ${number} on ${fmtDate(b.event_date)} (${sess.label}). Total ₹${billing.grand_total}${advance > 0 ? `, advance ₹${advance}` : ''}`,
      booking: await loadBooking(db, booking.id),
    });
  } catch (error) {
    if (t) await t.rollback().catch(() => {});
    sendError(res, next, error);
  }
};

// PUT /:id — change customer / event details; a session change re-prices the hall line
const update = async (req, res, next) => {
  const db = req.db;
  try {
    const { BanquetBooking, Billing, BillingItem } = db;
    const booking = await BanquetBooking.findByPk(req.params.id);
    if (!booking) return res.status(404).json({ message: 'Banquet booking not found' });
    if (booking.status === 'cancelled') throw bad('This booking is cancelled');
    const config = await loadConfig(db);
    const b = req.body || {};
    const patch = {};
    for (const k of ['customer_name', 'phone', 'company_name', 'event_type', 'notes']) {
      if (b[k] !== undefined) patch[k] = b[k] === '' ? null : String(b[k]).trim();
    }
    if (patch.customer_name === null) throw bad('Enter the customer name');
    if (patch.phone === null) throw bad('Enter a valid contact number');
    if (b.gstin !== undefined) patch.gstin = b.gstin ? String(b.gstin).trim().toUpperCase() : null;
    if (b.expected_guests !== undefined) patch.expected_guests = parseInt(b.expected_guests) || null;

    const newDate = b.event_date || booking.event_date;
    const newSessionKey = b.session || booking.session;
    const moved = newDate !== booking.event_date || newSessionKey !== booking.session;
    let sess = findSession(config, newSessionKey);
    if (moved) {
      if (!sess) throw bad('Pick a session');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(newDate))) throw bad('Pick the event date');
      if (newDate !== booking.event_date && newDate < istToday()) throw bad('Event date is in the past');
      const clash = await findClash(db, config, newDate, sess.key, booking.id);
      if (clash) throw bad(`Hall is already booked on ${fmtDate(newDate)} (${(findSession(config, clash.session) || {}).label || clash.session}) for ${clash.customer_name} — ${clash.booking_number}`);
      patch.event_date = newDate;
      patch.session = sess.key;
    }

    const billing = booking.billing_id ? await Billing.findByPk(booking.billing_id) : null;
    const before = booking.toJSON();
    await booking.update(patch);

    if (billing) {
      const billingPatch = {};
      if (moved) billingPatch.due_date = newDate;
      if (b.gstin !== undefined && patch.gstin && !billing.gst_bill_number) billingPatch.gst_bill_number = 'GST';
      // Session change: a standard rent follows the new session's rate; a negotiated rent is kept
      // (change it on the bill if the deal changes). A given hall_rate always wins.
      const hall = await BillingItem.findOne({ where: { billing_id: billing.id, description: { [Op.like]: `${HALL_PREFIX}%` } } });
      const rateGiven = b.hall_rate != null && b.hall_rate !== '';
      if (hall && (newSessionKey !== before.session || rateGiven)) {
        const oldStd = r2((findSession(config, before.session) || {}).rate);
        const cur = r2(hall.unit_price);
        const rate = rateGiven ? r2(b.hall_rate) : (cur === oldStd ? r2(sess.rate) : cur);
        await hall.update(hallLine(config, sess, rate));
      }
      if (Object.keys(billingPatch).length) await billing.update(billingPatch);
      await recalculateBillingTotals(billing, BillingItem);
    }
    if (db.Guest && booking.guest_id && (patch.gstin || patch.company_name)) {
      const g = await db.Guest.findByPk(booking.guest_id);
      if (g) await g.update({ gstin: patch.gstin || g.gstin, company_name: patch.company_name || g.company_name }).catch(() => {});
    }
    if (db.AuditLog) {
      logAudit(db.AuditLog, {
        action: 'banquet_update', entity_type: 'BanquetBooking', entity_id: booking.id,
        user_id: req.user?.id, ip_address: req.ip,
        old_values: { event_date: before.event_date, session: before.session }, new_values: { ...patch, hall_rate: b.hall_rate },
      }).catch(() => {});
    }
    res.json({ message: `${booking.booking_number} updated`, booking: await loadBooking(db, booking.id) });
  } catch (error) { sendError(res, next, error); }
};

// POST /:id/items — add an extra (decoration, sound, ...)
const addItem = async (req, res, next) => {
  const db = req.db;
  try {
    const { BanquetBooking, Billing, BillingItem } = db;
    const booking = await BanquetBooking.findByPk(req.params.id);
    if (!booking || !booking.billing_id) return res.status(404).json({ message: 'Banquet booking not found' });
    if (booking.status === 'cancelled') throw bad('This booking is cancelled');
    const { name, quantity, rate } = req.body || {};
    if (!String(name || '').trim()) throw bad('Enter what the charge is for');
    if (!(r2(rate) > 0)) throw bad('Enter the rate');
    const config = await loadConfig(db);
    const billing = await Billing.findByPk(booking.billing_id);
    await BillingItem.create({ billing_id: billing.id, date: istToday(), ...extraLine(config, { name, quantity, rate }) });
    await recalculateBillingTotals(billing, BillingItem);
    res.status(201).json({ message: `Added ${String(name).trim()}`, booking: await loadBooking(db, booking.id) });
  } catch (error) { sendError(res, next, error); }
};

// DELETE /:id/items/:itemId — remove an extra (not the hall rent)
const removeItem = async (req, res, next) => {
  const db = req.db;
  try {
    const { BanquetBooking, Billing, BillingItem } = db;
    const booking = await BanquetBooking.findByPk(req.params.id);
    if (!booking || !booking.billing_id) return res.status(404).json({ message: 'Banquet booking not found' });
    if (booking.status === 'cancelled') throw bad('This booking is cancelled');
    const item = await BillingItem.findOne({ where: { id: req.params.itemId, billing_id: booking.billing_id } });
    if (!item) return res.status(404).json({ message: 'Charge not found' });
    if (String(item.description).startsWith(HALL_PREFIX)) throw bad('Hall rent cannot be removed — change the session or rate instead');
    await item.destroy();
    const billing = await Billing.findByPk(booking.billing_id);
    await recalculateBillingTotals(billing, BillingItem);
    res.json({ message: `Removed ${item.description}`, booking: await loadBooking(db, booking.id) });
  } catch (error) { sendError(res, next, error); }
};

// POST /:id/payments — collect advance / balance
const addPayment = async (req, res, next) => {
  const db = req.db;
  try {
    const { BanquetBooking, Billing, Payment } = db;
    const booking = await BanquetBooking.findByPk(req.params.id);
    if (!booking || !booking.billing_id) return res.status(404).json({ message: 'Banquet booking not found' });
    if (booking.status === 'cancelled') throw bad('This booking is cancelled');
    const amount = r2(req.body?.amount);
    const method = req.body?.payment_method;
    if (!(amount > 0)) throw bad('Enter the amount');
    if (!METHODS.includes(method)) throw bad('Pick the payment method');
    const billing = await Billing.findByPk(booking.billing_id);
    const grand = parseFloat(billing.grand_total) || 0;
    const paidBefore = parseFloat(billing.paid_amount) || 0;
    const due = r2(grand - paidBefore);
    if (due <= 0) throw bad('Nothing due on this booking');
    if (amount > due) throw bad(`₹${amount} is more than the balance ₹${due}`);
    // Everything collected until the event is marked done counts as advance
    const isAdvance = booking.status === 'booked';
    await Payment.create({
      billing_id: billing.id,
      amount,
      payment_type: 'payment',
      payment_method: method,
      transaction_ref: req.body?.transaction_ref || null,
      received_by: req.user?.id || null,
      notes: `Banquet ${isAdvance ? 'advance' : 'payment'} - ${booking.booking_number}`,
    });
    const paid = r2(paidBefore + amount);
    await billing.update({ paid_amount: paid, balance_due: r2(grand - paid), payment_status: derivePaymentStatus(paid, grand) });
    res.status(201).json({ message: `₹${amount} received for ${booking.booking_number}. Balance ₹${Math.max(0, r2(grand - paid))}`, booking: await loadBooking(db, booking.id) });
  } catch (error) { sendError(res, next, error); }
};

// PUT /:id/status — completed / booked (reopen) / cancelled
const setStatus = async (req, res, next) => {
  const db = req.db;
  try {
    const { BanquetBooking, Billing } = db;
    const booking = await BanquetBooking.findByPk(req.params.id);
    if (!booking) return res.status(404).json({ message: 'Banquet booking not found' });
    const { status, reason } = req.body || {};
    if (!['booked', 'completed', 'cancelled'].includes(status)) throw bad('Unknown status');
    if (booking.status === 'cancelled') throw bad('This booking is cancelled');
    const billing = booking.billing_id ? await Billing.findByPk(booking.billing_id) : null;
    if (status === 'cancelled') {
      if (!String(reason || '').trim()) throw bad('Give a reason for cancelling');
      if (billing && parseFloat(billing.paid_amount) > 0) {
        throw bad(`₹${billing.paid_amount} has been paid on this booking. Refund it in Billing (bill ${billing.invoice_number}) before cancelling.`);
      }
    }
    const prev = booking.status;
    await booking.update({ status, cancel_reason: status === 'cancelled' ? String(reason).trim().slice(0, 255) : booking.cancel_reason });
    if (status === 'cancelled' && billing) {
      // Nothing was paid: drop the bill so it never shows as pending money
      await db.BillingItem.destroy({ where: { billing_id: billing.id } });
      await billing.destroy();
      await booking.update({ billing_id: null });
    }
    if (db.AuditLog) {
      logAudit(db.AuditLog, {
        action: `banquet_${status}`, entity_type: 'BanquetBooking', entity_id: booking.id,
        user_id: req.user?.id, ip_address: req.ip,
        old_values: { status: prev }, new_values: { status, reason },
      }).catch(() => {});
    }
    const label = { booked: 'reopened', completed: 'marked as done', cancelled: 'cancelled' }[status];
    res.json({ message: `${booking.booking_number} ${label}`, booking: await loadBooking(db, booking.id) });
  } catch (error) { sendError(res, next, error); }
};

// PUT /:id/items/:itemId — change a charge's rate / qty / name (deal renegotiated)
const updateItem = async (req, res, next) => {
  const db = req.db;
  try {
    const { BanquetBooking, Billing, BillingItem } = db;
    const booking = await BanquetBooking.findByPk(req.params.id);
    if (!booking || !booking.billing_id) return res.status(404).json({ message: 'Banquet booking not found' });
    if (booking.status === 'cancelled') throw bad('This booking is cancelled');
    const item = await BillingItem.findOne({ where: { id: req.params.itemId, billing_id: booking.billing_id } });
    if (!item) return res.status(404).json({ message: 'Charge not found' });
    const { rate, quantity, name } = req.body || {};
    const unit = rate != null && rate !== '' ? r2(rate) : r2(item.unit_price);
    const qty = quantity != null && quantity !== '' ? Math.max(1, parseInt(quantity) || 1) : (parseFloat(item.quantity) || 1);
    if (unit < 0) throw bad('Rate cannot be negative');
    const isHall = String(item.description).startsWith(HALL_PREFIX);
    const patch = { unit_price: unit, quantity: isHall ? 1 : qty, amount: r2(unit * (isHall ? 1 : qty)) };
    if (!isHall && name && String(name).trim()) patch.description = String(name).trim().slice(0, 200);
    const old = { description: item.description, unit_price: item.unit_price, quantity: item.quantity };
    await item.update(patch);
    const billing = await Billing.findByPk(booking.billing_id);
    await recalculateBillingTotals(billing, BillingItem);
    if (db.AuditLog) {
      logAudit(db.AuditLog, {
        action: 'banquet_rate_change', entity_type: 'BanquetBooking', entity_id: booking.id,
        user_id: req.user?.id, ip_address: req.ip, old_values: old, new_values: patch,
      }).catch(() => {});
    }
    res.json({ message: `${patch.description || item.description}: ₹${patch.amount}. New total ₹${billing.grand_total}`, booking: await loadBooking(db, booking.id) });
  } catch (error) { sendError(res, next, error); }
};

// PUT /:id/agreed-total — { amount } final price incl. GST; empty clears the adjustment
const setAgreedTotal = async (req, res, next) => {
  const db = req.db;
  try {
    const { BanquetBooking, Billing, BillingItem } = db;
    const booking = await BanquetBooking.findByPk(req.params.id);
    if (!booking || !booking.billing_id) return res.status(404).json({ message: 'Banquet booking not found' });
    if (booking.status === 'cancelled') throw bad('This booking is cancelled');
    const billing = await Billing.findByPk(booking.billing_id);
    const before = parseFloat(billing.grand_total);
    await applyAgreedTotal(BillingItem, billing, req.body?.amount);
    const paid = parseFloat(billing.paid_amount) || 0;
    if (db.AuditLog) {
      logAudit(db.AuditLog, {
        action: 'banquet_agreed_total', entity_type: 'BanquetBooking', entity_id: booking.id,
        user_id: req.user?.id, ip_address: req.ip, old_values: { grand_total: before }, new_values: { grand_total: billing.grand_total, discount: billing.discount_amount },
      }).catch(() => {});
    }
    const extra = paid > parseFloat(billing.grand_total) ? ` — ₹${r2(paid - billing.grand_total)} already paid over this; refund it in Billing` : '';
    res.json({ message: `Total is now ₹${billing.grand_total}${extra}`, booking: await loadBooking(db, booking.id) });
  } catch (error) { sendError(res, next, error); }
};

module.exports = {
  getConfig, saveConfig, list, getById, create, update, addItem, removeItem, addPayment, setStatus,
  updateItem, setAgreedTotal,
  loadConfig,
};
