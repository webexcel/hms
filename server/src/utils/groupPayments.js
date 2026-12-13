const { Op } = require('sequelize');
const { derivePaymentStatus } = require('./billingUtils');

const r2 = (n) => Math.round(n * 100) / 100;

/**
 * A group often pays in one go and the money lands on one room's bill (usually the primary).
 * Spread it: move extra payment from overpaid rooms to rooms of the same group that still owe.
 * Payment rows keep their method, reference and dates (a split row copies them), so Cash Ledger
 * and Shift Handover totals don't change. Only checked-in rooms: a not-yet-checked-in booking's
 * advance is matched at its check-in.
 *
 * Returns { rooms, moves, can_adjust }. With preview: true nothing is changed.
 */
async function rebalanceGroup(db, groupId, { preview = false, userId = null, ip = null } = {}) {
  const { Reservation, Room, Billing, Payment, sequelize } = db;
  const reservations = await Reservation.findAll({
    where: { group_id: groupId, status: 'checked_in' },
    include: [{ model: Room, as: 'room' }, { model: Billing, as: 'billing' }],
    order: [['is_group_primary', 'DESC'], ['id', 'ASC']],
  });
  const rows = reservations.filter(r => r.billing).map(r => {
    const total = parseFloat(r.billing.grand_total) || 0;
    const paid = parseFloat(r.billing.paid_amount) || 0;
    return { r, billing: r.billing, room: r.room?.room_number || '-', total, paid, diff: r2(paid - total) };
  });
  const surplus = rows.filter(x => x.total > 0 && x.diff > 0);
  const deficit = rows.filter(x => x.total > 0 && x.diff < 0);
  const canAdjust = surplus.length > 0 && deficit.length > 0;
  const summary = () => rows.map(x => ({
    reservation_id: x.r.id, room: x.room, status: x.r.status, source: x.r.source, ota_payment: x.r.ota_payment,
    total: x.total, paid: x.paid, balance: r2(x.total - x.paid),
  }));
  if (preview || !canAdjust) return { rooms: summary(), moves: [], can_adjust: canAdjust };

  const moves = [];
  await sequelize.transaction(async (t) => {
    for (const need of deficit) {
      let owed = -need.diff;
      for (const give of surplus) {
        if (owed <= 0) break;
        if (give.diff <= 0) continue;
        let take = Math.min(owed, give.diff);
        // Move whole payment rows, newest first, splitting the last one if needed
        const pays = await Payment.findAll({
          where: { billing_id: give.billing.id, payment_type: 'payment', payment_method: { [Op.ne]: 'ota_collected' } },
          order: [['id', 'DESC']], transaction: t,
        });
        for (const p of pays) {
          if (take <= 0) break;
          const amt = parseFloat(p.amount) || 0;
          if (amt <= 0) continue;
          const part = r2(Math.min(amt, take));
          const tag = `(group: moved from Room ${give.room})`;
          const note = (p.notes || 'Payment').includes(tag) ? p.notes : `${p.notes || 'Payment'} ${tag}`.slice(0, 500);
          if (part >= amt) {
            await p.update({ billing_id: need.billing.id, notes: note }, { transaction: t });
          } else {
            await p.update({ amount: r2(amt - part) }, { transaction: t });
            const np = await Payment.create({
              billing_id: need.billing.id, amount: part, payment_type: 'payment',
              payment_method: p.payment_method, transaction_ref: p.transaction_ref,
              payment_date: p.payment_date, received_by: p.received_by, notes: note,
            }, { transaction: t });
            // Keep the original time so ledgers / shift windows count it where they did before
            await sequelize.query('UPDATE payments SET created_at = ? WHERE id = ?', {
              replacements: [p.created_at || p.createdAt || p.payment_date, np.id], transaction: t,
            });
          }
          take = r2(take - part);
          owed = r2(owed - part);
          give.diff = r2(give.diff - part);
          give.paid = r2(give.paid - part);
          need.paid = r2(need.paid + part);
          moves.push({ from: give.room, to: need.room, amount: part });
        }
      }
    }
    for (const x of rows) {
      await x.billing.update({
        paid_amount: x.paid,
        balance_due: Math.max(0, r2(x.total - x.paid)),
        payment_status: derivePaymentStatus(x.paid, x.total),
      }, { transaction: t });
    }
  });

  if (moves.length && db.AuditLog) {
    const { logAudit } = require('./auditLogger');
    logAudit(db.AuditLog, {
      action: 'group_payment_rebalance', entity_type: 'Group', entity_id: reservations[0].id,
      user_id: userId, ip_address: ip, new_values: { group_id: groupId, moves },
    }).catch(() => {});
  }
  return { rooms: summary(), moves, can_adjust: false };
}

/** "₹378 Room 302 → Room 308, ..." */
function describeMoves(moves) {
  const byPair = {};
  moves.forEach(m => { const k = `Room ${m.from} → Room ${m.to}`; byPair[k] = r2((byPair[k] || 0) + m.amount); });
  return Object.entries(byPair).map(([k, v]) => `₹${v} ${k}`).join(', ');
}

/** Same rule as the client's getOtaPayer: OTA collected from the guest and pays the hotel later. */
const OTA_SOURCES = ['agoda', 'mmt', 'makemytrip', 'goibibo', 'booking_com', 'bookingcom', 'expedia', 'airbnb', 'hotelmania', 'ota_other', 'ota'];
function owedByOta(source, otaPayment) {
  if (!source || otaPayment === 'pay_at_hotel') return false;
  const key = String(source).trim().toLowerCase().replace(/[\s.-]+/g, '_');
  return OTA_SOURCES.includes(key) || OTA_SOURCES.includes(key.replace(/_/g, ''));
}

module.exports = { rebalanceGroup, describeMoves, owedByOta };
