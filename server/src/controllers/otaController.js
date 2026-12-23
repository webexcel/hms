const { Op } = require('sequelize');
const dayjs = require('dayjs');
const { owedByOta, isOtaSource } = require('../utils/groupPayments');
const { derivePaymentStatus } = require('../utils/billingUtils');
const { logAudit } = require('../utils/auditLogger');

// OTA bookings and what each OTA owes / has paid the hotel.
//
// Money handled by the OTA is stored as payments with method 'ota_collected':
//   • commission  — notes mention "commission"; kept by the OTA, closes that part of the bill
//   • payout      — the amount the OTA transferred to the hotel's bank (settlement_status 'settled')
//   • pending     — collected by the OTA, not yet paid out (settlement_status 'pending', channel manager)
// These never count in the front-office cash / shift reports.

const OTA_NAMES = {
  agoda: 'Agoda', mmt: 'MakeMyTrip', makemytrip: 'MakeMyTrip', goibibo: 'Goibibo',
  booking_com: 'Booking.com', bookingcom: 'Booking.com', expedia: 'Expedia', airbnb: 'Airbnb',
  hotelmania: 'Hotel Mania', ota_other: 'OTA', ota: 'OTA',
};
const otaName = (source) => {
  const key = String(source || '').trim().toLowerCase().replace(/[\s.-]+/g, '_');
  return OTA_NAMES[key] || OTA_NAMES[key.replace(/_/g, '')] || source;
};
const r2 = (n) => Math.round((parseFloat(n) || 0) * 100) / 100;
const isCommission = (p) => /commission/i.test(p.notes || '');
const STAYED = ['checked_in', 'checked_out'];

const buildRow = (r) => {
  const b = r.billing;
  const payments = b?.payments || [];
  const ota = payments.filter(p => p.payment_method === 'ota_collected' && p.payment_type !== 'refund');
  const atHotel = payments.filter(p => p.payment_method !== 'ota_collected');
  const guestPaid = r2(atHotel.reduce((s, p) => s + (p.payment_type === 'refund' ? -1 : 1) * (parseFloat(p.amount) || 0), 0));
  const commission = r2(ota.filter(isCommission).reduce((s, p) => s + (parseFloat(p.amount) || 0), 0));
  const pending = r2(ota.filter(p => !isCommission(p) && p.settlement_status === 'pending').reduce((s, p) => s + (parseFloat(p.amount) || 0), 0));
  const payoutRows = ota.filter(p => !isCommission(p) && p.settlement_status !== 'pending');
  const received = r2(payoutRows.reduce((s, p) => s + (parseFloat(p.amount) || 0), 0));
  const grand = r2(b?.grand_total);
  const balance = r2(b?.balance_due);
  const paysLater = owedByOta(r.source, r.ota_payment);
  const stayed = STAYED.includes(r.status);
  const owed = stayed ? r2((paysLater ? Math.max(0, balance) : 0) + pending) : 0;
  let state = 'settled';
  if (['cancelled', 'no_show'].includes(r.status)) state = 'cancelled';
  else if (!stayed) state = 'upcoming';
  else if (!b) state = 'no_bill';
  else if (owed >= 1) state = 'owed';
  else if (paysLater === false && balance >= 1) state = 'guest_due';

  return {
    reservation_id: r.id,
    reservation_number: r.reservation_number,
    group_id: r.group_id,
    source: r.source,
    ota: otaName(r.source),
    ota_payment: r.ota_payment || 'prepaid',
    ota_booking_id: r.ota_booking_id,
    status: r.status,
    check_in_date: r.check_in_date,
    check_out_date: r.check_out_date,
    actual_check_out: r.actual_check_out,
    nights: r.nights,
    room: r.room?.room_number || null,
    guest: r.guest ? `${r.guest.first_name || ''} ${r.guest.last_name || ''}`.trim() : '',
    guest_phone: r.guest?.phone || null,
    billing_id: b?.id || null,
    invoice_number: b?.invoice_number || null,
    grand_total: grand,
    guest_paid: guestPaid,
    commission,
    received,
    pending,
    balance_due: balance,
    owed,
    state,
    payouts: payoutRows.map(p => ({
      id: p.id, amount: r2(p.amount), date: p.settlement_date || p.payment_date, reference: p.transaction_ref, notes: p.notes,
    })),
    commissions: ota.filter(isCommission).map(p => ({ id: p.id, amount: r2(p.amount), date: p.payment_date, notes: p.notes })),
  };
};

// GET /ota/transactions?from&to&ota&state&q
const list = async (req, res, next) => {
  try {
    const { Reservation, Room, Guest, Billing, Payment } = req.db;
    const from = req.query.from || dayjs().subtract(12, 'month').format('YYYY-MM-DD');
    const to = req.query.to || dayjs().add(2, 'month').format('YYYY-MM-DD');
    const { ota, state, q } = req.query;

    const reservations = await Reservation.findAll({
      where: {
        source: { [Op.notIn]: ['direct', 'walk_in', 'phone', 'email', 'corporate'] },
        check_in_date: { [Op.between]: [from, to] },
      },
      include: [
        { model: Room, as: 'room', attributes: ['room_number'] },
        { model: Guest, as: 'guest', attributes: ['first_name', 'last_name', 'phone'] },
        { model: Billing, as: 'billing', include: [{ model: Payment, as: 'payments' }] },
      ],
      order: [['check_in_date', 'DESC'], ['id', 'DESC']],
    });

    let rows = reservations.filter(r => isOtaSource(r.source)).map(buildRow);
    const otas = [...new Set(rows.map(r => r.ota))].sort();

    // Summary over everything in the date range (before the OTA / state / search filters)
    const sumBy = (list) => ({
      bookings: list.filter(r => r.state !== 'cancelled').length,
      business: r2(list.filter(r => r.state !== 'cancelled').reduce((s, r) => s + r.grand_total, 0)),
      guest_paid: r2(list.reduce((s, r) => s + r.guest_paid, 0)),
      commission: r2(list.reduce((s, r) => s + r.commission, 0)),
      received: r2(list.reduce((s, r) => s + r.received, 0)),
      owed: r2(list.reduce((s, r) => s + r.owed, 0)),
      owed_bookings: list.filter(r => r.state === 'owed').length,
    });
    const byOta = otas.map(name => ({ ota: name, ...sumBy(rows.filter(r => r.ota === name)) }));

    if (ota) rows = rows.filter(r => r.ota === ota);
    if (state && state !== 'all') rows = rows.filter(r => r.state === state);
    if (q) {
      const s = String(q).toLowerCase();
      rows = rows.filter(r => [r.reservation_number, r.guest, r.room, r.ota_booking_id, r.invoice_number, ...r.payouts.map(p => p.reference)]
        .some(v => v && String(v).toLowerCase().includes(s)));
    }

    res.json({ from, to, otas, summary: sumBy(rows), by_ota: byOta, rows });
  } catch (error) {
    next(error);
  }
};

// POST /ota/settle — record a payout from the OTA (one bank transfer can cover many bookings)
// body: { received_on, reference, notes, items: [{ billing_id, payout, commission }] }
const settle = async (req, res, next) => {
  try {
    const { sequelize, Billing, Payment, Reservation, AuditLog, OtherReceipt } = req.db;
    const { received_on, reference, notes } = req.body;
    const items = Array.isArray(req.body.items) ? req.body.items : [];
    if (!items.length) return res.status(400).json({ message: 'Select at least one booking' });
    const day = received_on ? dayjs(received_on) : dayjs();
    if (!day.isValid() || day.isAfter(dayjs(), 'day')) return res.status(400).json({ message: 'Received date cannot be in the future' });
    // 'bank' = transferred to the hotel's account (not front-desk money);
    // cash/upi/card = handed over at the front desk, so it also goes into the open shift
    const receivedAs = ['cash', 'upi', 'card'].includes(req.body.received_as) ? req.body.received_as : 'bank';
    const atDesk = receivedAs !== 'bank';
    if (!atDesk && !['admin', 'manager'].includes(req.user?.role)) {
      return res.status(403).json({ message: 'Only a manager can record a bank-transfer payout. At the desk, choose Cash or UPI.' });
    }
    if (atDesk && !day.isSame(dayjs(), 'day')) {
      return res.status(400).json({ message: 'Money received at the front desk goes into today\'s shift — set Received on to today' });
    }
    const deskPayouts = {}; // OTA name → { amount, payment_ids, bookings }

    const done = [];
    await sequelize.transaction(async (t) => {
      for (const it of items) {
        const payout = r2(it.payout);
        const commission = r2(it.commission);
        if (payout < 0 || commission < 0 || payout + commission <= 0) {
          throw Object.assign(new Error('Enter the payout and/or commission for every selected booking'), { status: 400 });
        }
        const billing = await Billing.findByPk(it.billing_id, {
          include: [{ model: Payment, as: 'payments' }], transaction: t, lock: t.LOCK.UPDATE,
        });
        if (!billing) throw Object.assign(new Error('Bill not found'), { status: 404 });
        const reservation = billing.reservation_id ? await Reservation.findByPk(billing.reservation_id, { transaction: t }) : null;
        if (!reservation || !isOtaSource(reservation.source)) {
          throw Object.assign(new Error(`${billing.invoice_number} is not an OTA booking`), { status: 400 });
        }
        const name = otaName(reservation.source);
        const pendingRows = (billing.payments || []).filter(p => p.payment_method === 'ota_collected' && p.settlement_status === 'pending');
        const pending = r2(pendingRows.reduce((s, p) => s + (parseFloat(p.amount) || 0), 0));
        const balance = r2(billing.balance_due);
        const settleable = r2(Math.max(0, balance) + pending);
        if (payout + commission > settleable + 0.5) {
          throw Object.assign(new Error(`${reservation.reservation_number}: payout + commission ₹${r2(payout + commission)} is more than the ₹${settleable} owed by ${name}`), { status: 400 });
        }

        // Money the OTA already holds (pending) is now paid out: mark it settled first
        let fromPending = Math.min(pending, payout + commission);
        for (const p of pendingRows) {
          await p.update({ settlement_status: 'settled', settlement_date: day.format('YYYY-MM-DD'), transaction_ref: reference || p.transaction_ref }, { transaction: t });
        }
        // The rest closes the bill's balance: commission first, then the payout
        let newMoney = r2(payout + commission - fromPending);
        const created = [];
        const addRow = async (amount, rowNotes, extra) => {
          if (amount <= 0) return;
          created.push(await Payment.create({
            billing_id: billing.id, payment_type: 'payment', payment_method: 'ota_collected', amount,
            payment_date: day.toDate(), received_by: req.user?.id || null, notes: rowNotes, ...extra,
          }, { transaction: t }));
        };
        const commissionNew = Math.min(commission, newMoney);
        await addRow(commissionNew, `OTA commission - ${name}${notes ? ` | ${notes}` : ''}`, { settlement_status: 'na' });
        newMoney = r2(newMoney - commissionNew);
        await addRow(newMoney, `OTA payout - ${name}${atDesk ? ` (${receivedAs} at desk)` : ''}${notes ? ` | ${notes}` : ''}`, {
          settlement_status: 'settled', settlement_date: day.format('YYYY-MM-DD'), transaction_ref: reference || null,
        });

        if (atDesk && payout > 0) {
          // The payout part: settled OTA-held rows plus the new payout row (commission is not cash)
          const payoutIds = [...pendingRows.map(p => p.id), ...created.filter(p => p.settlement_status === 'settled').map(p => p.id)];
          const d = deskPayouts[name] || (deskPayouts[name] = { amount: 0, payment_ids: [], bookings: [] });
          d.amount = r2(d.amount + payout);
          d.payment_ids.push(...payoutIds);
          d.bookings.push(reservation.reservation_number);
        }

        const added = created.reduce((s, p) => s + (parseFloat(p.amount) || 0), 0);
        const paid = r2((parseFloat(billing.paid_amount) || 0) + added);
        const grand = r2(billing.grand_total);
        await billing.update({ paid_amount: paid, balance_due: r2(grand - paid), payment_status: derivePaymentStatus(paid, grand) }, { transaction: t });
        done.push({ reservation: reservation.reservation_number, ota: name, payout, commission, payment_ids: created.map(p => p.id) });
      }

      // Cash/UPI handed over at the desk: count it in the open shift (Format A → Other Cash Received)
      for (const [name, d] of Object.entries(deskPayouts)) {
        await OtherReceipt.create({
          amount: d.amount,
          source: name.slice(0, 50),
          received_from: String(req.body.received_from || '').trim().slice(0, 100) || null,
          notes: [`Payout for ${d.bookings.join(', ')}`, reference, notes].filter(Boolean).join(' | ').slice(0, 255),
          payment_method: receivedAs,
          shift_date: dayjs().format('YYYY-MM-DD'),
          created_by: req.user?.id || null,
          ota_payment_ids: d.payment_ids,
        }, { transaction: t });
      }
    });

    if (AuditLog) {
      done.forEach(d => logAudit(AuditLog, {
        action: 'ota_payout', entity_type: 'Reservation', entity_id: null, user_id: req.user?.id, ip_address: req.ip,
        new_values: { ...d, received_on: day.format('YYYY-MM-DD'), reference },
      }).catch(() => {}));
    }
    const totalPayout = r2(done.reduce((s, d) => s + d.payout, 0));
    const deskNote = atDesk ? ` — ₹${totalPayout} added to this shift's cash report (${receivedAs.toUpperCase()})` : '';
    res.json({ message: `Payout ₹${totalPayout} recorded for ${done.length} booking(s)${deskNote}`, settled: done, received_as: receivedAs });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    next(error);
  }
};

// DELETE /ota/payments/:paymentId — undo a payout / commission entered by mistake
const removePayment = async (req, res, next) => {
  try {
    const { sequelize, Billing, Payment, AuditLog, OtherReceipt } = req.db;
    const p = await Payment.findByPk(req.params.paymentId);
    if (!p || p.payment_method !== 'ota_collected') return res.status(404).json({ message: 'OTA payment not found' });

    // Was this payout handed over at the desk? Then its cash sits in a shift report too.
    let receipt = null;
    if (OtherReceipt) {
      const linked = await OtherReceipt.findAll({ where: { ota_payment_ids: { [Op.ne]: null } } }).catch(() => []);
      receipt = linked.find(r => (Array.isArray(r.ota_payment_ids) ? r.ota_payment_ids : []).map(Number).includes(p.id)) || null;
      if (receipt?.shift_handover_id) {
        return res.status(400).json({
          message: `The cash for this payout was counted in a shift that is already closed, so it can't be removed here. Record a correction in the shift report instead.`,
        });
      }
    }

    await sequelize.transaction(async (t) => {
      if (receipt) {
        const left = r2((parseFloat(receipt.amount) || 0) - (parseFloat(p.amount) || 0));
        const ids = receipt.ota_payment_ids.map(Number).filter(id => id !== p.id);
        if (left <= 0 || !ids.length) await receipt.destroy({ transaction: t });
        else await receipt.update({ amount: left, ota_payment_ids: ids }, { transaction: t });
      }
      const billing = await Billing.findByPk(p.billing_id, { transaction: t, lock: t.LOCK.UPDATE });
      await p.destroy({ transaction: t });
      if (billing) {
        const paid = r2(Math.max(0, (parseFloat(billing.paid_amount) || 0) - (parseFloat(p.amount) || 0)));
        const grand = r2(billing.grand_total);
        await billing.update({ paid_amount: paid, balance_due: r2(grand - paid), payment_status: derivePaymentStatus(paid, grand) }, { transaction: t });
      }
    });
    if (AuditLog) {
      logAudit(AuditLog, {
        action: 'ota_payout_removed', entity_type: 'Payment', entity_id: p.id, user_id: req.user?.id, ip_address: req.ip,
        old_values: { amount: p.amount, notes: p.notes, transaction_ref: p.transaction_ref, billing_id: p.billing_id },
      }).catch(() => {});
    }
    res.json({ message: `Removed ₹${r2(p.amount)} (${p.notes || 'OTA payment'})` });
  } catch (error) {
    next(error);
  }
};

module.exports = { list, settle, removePayment, otaName };
