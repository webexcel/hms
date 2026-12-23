const { Op } = require('sequelize');
const dayjs = require('dayjs');
const { owedByOta, isOtaSource } = require('../utils/groupPayments');
const { otaName } = require('./otaController');

// Reports dashboard: one call for a date range (from..to, both inclusive).
//
//   • Occupancy — a room is occupied on a night when a stayed booking (checked in / checked out)
//     covers it: check_in_date <= night < check_out_date. Same-day (hourly) stays count for their day.
//     Confirmed / pending bookings show separately as "booked" (not yet arrived).
//   • Room revenue — the booking's room charges on its bill (before GST), spread evenly over its
//     nights; the booked rate when there is no bill yet. Only nights inside the range count.
//   • Collections — payments by payment date. Desk money (cash/UPI/card/bank) is kept apart from
//     money handled by an OTA (payout, commission, still with the OTA).
//   • GST — bills of guests who checked out in the range (and bills with no booking, by bill date).
//   • Outstanding — bills still owing today, whatever the range.

const r2 = (n) => Math.round((parseFloat(n) || 0) * 100) / 100;
const num = (n) => parseFloat(n) || 0;
const STAYED = ['checked_in', 'checked_out'];
const BOOKED = ['confirmed', 'pending'];
const SOURCE_LABELS = { walk_in: 'Walk-in', direct: 'Direct / Phone', website: 'Website', phone: 'Phone', corporate: 'Corporate' };
const sourceLabel = (s) => SOURCE_LABELS[s] || (isOtaSource(s) ? otaName(s) : (s ? String(s).replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : 'Unknown'));
const ROOM_TYPE_LABELS = { standard: 'Standard', executive: 'Executive', comfort: 'Comfort', comfort_executive: 'Comfort Executive', suite: 'Suite' };
const isCommission = (p) => /commission/i.test(p.notes || '');
// Dates in hotel time (IST) even when the server clock runs in UTC. DATEONLY values come as strings.
const dateStr = (d) => {
  if (!d) return null;
  if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  const dt = d instanceof Date ? d : new Date(d);
  return Number.isNaN(dt.getTime()) ? null : dt.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
};

const overview = async (req, res, next) => {
  try {
    const { Room, Reservation, Billing, BillingItem, Payment, Guest, OtherReceipt } = req.db;
    const from = dayjs(req.query.from || req.query.start_date);
    const to = dayjs(req.query.to || req.query.end_date);
    if (!from.isValid() || !to.isValid()) return res.status(400).json({ message: 'from and to dates are required (YYYY-MM-DD)' });
    if (to.isBefore(from, 'day')) return res.status(400).json({ message: '"To" date is before "From" date' });
    if (to.diff(from, 'day') > 400) return res.status(400).json({ message: 'Pick a range of at most 400 days' });

    const fromS = from.format('YYYY-MM-DD');
    const toS = to.format('YYYY-MM-DD');
    const endExcl = to.add(1, 'day').format('YYYY-MM-DD');
    const today = dateStr(new Date());
    const startAt = new Date(`${fromS}T00:00:00+05:30`);
    const endAt = new Date(`${endExcl}T00:00:00+05:30`);
    const nights = [];
    for (let d = from; !d.isAfter(to, 'day'); d = d.add(1, 'day')) nights.push(d.format('YYYY-MM-DD'));

    // ── Rooms ────────────────────────────────────────────────────────
    const rooms = await Room.findAll({ attributes: ['id', 'room_number', 'room_type', 'status'], raw: true });
    const totalRooms = rooms.length;
    const roomById = new Map(rooms.map(r => [r.id, r]));
    const roomsByType = {};
    rooms.forEach(r => { roomsByType[r.room_type] = (roomsByType[r.room_type] || 0) + 1; });

    // ── Bookings touching the range ──────────────────────────────────
    const reservations = await Reservation.findAll({
      where: {
        status: { [Op.ne]: 'enquiry' },
        [Op.or]: [
          { check_in_date: { [Op.between]: [fromS, toS] } },
          { check_in_date: { [Op.lte]: toS }, check_out_date: { [Op.gt]: fromS } },
        ],
      },
      attributes: ['id', 'reservation_number', 'room_id', 'status', 'source', 'check_in_date', 'check_out_date',
        'rate_per_night', 'is_complimentary', 'booking_type', 'ota_payment', 'group_id'],
      raw: true,
    });
    const resIds = reservations.map(r => r.id);
    const roomCharges = new Map();
    if (resIds.length) {
      const rows = await BillingItem.findAll({
        attributes: ['amount', 'item_type'],
        where: { item_type: 'room_charge' },
        include: [{ model: Billing, as: 'billing', attributes: ['reservation_id'], where: { reservation_id: { [Op.in]: resIds } } }],
        raw: true,
      });
      rows.forEach(x => {
        const id = x['billing.reservation_id'];
        roomCharges.set(id, (roomCharges.get(id) || 0) + num(x.amount));
      });
    }

    const daily = new Map(nights.map(n => [n, { date: n, occupied: 0, booked: 0, room_revenue: 0, arrivals: 0, departures: 0, collected: 0 }]));
    const types = {};
    const sources = {};
    let arrivals = 0; let departures = 0; let cancelled = 0; let noShows = 0;

    for (const r of reservations) {
      const ci = dateStr(r.check_in_date);
      const co = dateStr(r.check_out_date);
      const stayed = STAYED.includes(r.status);
      const booked = BOOKED.includes(r.status);
      const room = roomById.get(r.room_id);
      const type = room?.room_type || 'unknown';
      const stayNights = Math.max(1, dayjs(co).diff(dayjs(ci), 'day'));
      // Nights this booking holds the room: [ci, co) — a same-day stay holds its check-in day
      const held = [];
      if (co <= ci) held.push(ci);
      else for (let d = dayjs(ci); d.isBefore(dayjs(co), 'day'); d = d.add(1, 'day')) held.push(d.format('YYYY-MM-DD'));
      const inRange = held.filter(n => daily.has(n));

      const charges = roomCharges.has(r.id) ? roomCharges.get(r.id) : (r.is_complimentary ? 0 : num(r.rate_per_night) * stayNights);
      const perNight = charges / stayNights;

      const t = types[type] || (types[type] = { room_type: type, label: ROOM_TYPE_LABELS[type] || type, rooms: roomsByType[type] || 0, room_nights: 0, room_revenue: 0 });
      if (stayed) {
        inRange.forEach(n => { const d = daily.get(n); d.occupied += 1; d.room_revenue += perNight; });
        t.room_nights += inRange.length;
        t.room_revenue += perNight * inRange.length;
      } else if (booked) {
        inRange.forEach(n => { daily.get(n).booked += 1; });
      }

      // Arrivals / departures / sources: by check-in inside the range
      const arrivesInRange = ci >= fromS && ci <= toS;
      if (arrivesInRange) {
        const key = String(r.source || 'unknown').toLowerCase();
        const s = sources[key] || (sources[key] = { source: key, label: sourceLabel(key), is_ota: isOtaSource(key), bookings: 0, stayed: 0, upcoming: 0, cancelled: 0, room_nights: 0, room_revenue: 0 });
        s.bookings += 1;
        if (stayed) { s.stayed += 1; s.room_nights += stayNights; s.room_revenue += charges; }
        else if (booked) s.upcoming += 1;
        else s.cancelled += 1;
        if (r.status === 'cancelled') cancelled += 1;
        if (r.status === 'no_show') noShows += 1;
        if (stayed) { arrivals += 1; daily.get(ci).arrivals += 1; }
      }
      if (r.status === 'checked_out' && co >= fromS && co <= toS) { departures += 1; daily.get(co).departures += 1; }
    }

    // ── Collections ──────────────────────────────────────────────────
    const payments = await Payment.findAll({
      where: { payment_date: { [Op.gte]: startAt, [Op.lt]: endAt } },
      attributes: ['amount', 'payment_type', 'payment_method', 'payment_date', 'settlement_status', 'notes'],
      raw: true,
    });
    const col = { cash: 0, upi: 0, card: 0, bank_transfer: 0, refunds: 0, desk_net: 0, ota_payout: 0, ota_commission: 0, ota_pending: 0, other_receipts: 0 };
    for (const p of payments) {
      const amt = num(p.amount);
      const day = dateStr(p.payment_date);
      if (p.payment_method === 'ota_collected') {
        if (p.payment_type === 'refund') continue;
        if (isCommission(p)) col.ota_commission += amt;
        else if (p.settlement_status === 'pending') col.ota_pending += amt;
        else col.ota_payout += amt;
        continue;
      }
      if (p.payment_type === 'refund') {
        col.refunds += amt;
        if (daily.has(day)) daily.get(day).collected -= amt;
      } else {
        col[p.payment_method] = (col[p.payment_method] || 0) + amt;
        if (daily.has(day)) daily.get(day).collected += amt;
      }
    }
    col.desk_net = col.cash + col.upi + col.card + col.bank_transfer - col.refunds;

    // Other money at the desk not tied to a bill. OTA payouts taken at the desk are already in
    // ota_payout above (their receipt carries ota_payment_ids), so leave those out.
    let otherList = [];
    if (OtherReceipt) {
      otherList = await OtherReceipt.findAll({
        where: { shift_date: { [Op.between]: [fromS, toS] } },
        attributes: ['id', 'amount', 'source', 'received_from', 'payment_method', 'shift_date', 'notes', 'ota_payment_ids'],
        raw: true,
      }).catch(() => []);
      otherList = otherList.filter(o => {
        let ids = o.ota_payment_ids;
        if (typeof ids === 'string') { try { ids = JSON.parse(ids); } catch { ids = null; } }
        return !(Array.isArray(ids) && ids.length);
      });
      col.other_receipts = otherList.reduce((s, o) => s + num(o.amount), 0);
    }
    Object.keys(col).forEach(k => { col[k] = r2(col[k]); });

    // ── GST: bills closed in the range ───────────────────────────────
    const billInclude = [
      { model: Reservation, as: 'reservation', attributes: ['id', 'reservation_number', 'status', 'actual_check_out', 'check_out_date', 'source', 'ota_payment', 'room_id'], required: false },
      { model: Guest, as: 'guest', attributes: ['id', 'first_name', 'last_name', 'phone', 'gstin', 'company_name'], required: false },
    ];
    const gstBills = await Billing.findAll({
      where: {
        grand_total: { [Op.gt]: 0 },
        [Op.or]: [
          { '$reservation.status$': 'checked_out', '$reservation.actual_check_out$': { [Op.gte]: startAt, [Op.lt]: endAt } },
          { reservation_id: null, created_at: { [Op.gte]: startAt, [Op.lt]: endAt } },
        ],
      },
      include: [...billInclude, { model: BillingItem, as: 'items', attributes: ['item_type', 'amount', 'gst_rate'], required: false }],
      order: [['id', 'ASC']],
    });

    const byRate = {};
    const byType = {};
    const gstTotals = { bills: 0, gross: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, gst: 0, discount: 0, grand_total: 0 };
    const gstRows = gstBills.map(b => {
      const inter = num(b.igst_amount) > 0;
      // Same rule as the bill: the discount comes off every item in proportion, GST on the rest
      const gross = (b.items || []).reduce((s, it) => s + num(it.amount), 0);
      const ratio = gross > 0 ? Math.max(0, gross - Math.min(num(b.discount_amount), gross)) / gross : 1;
      (b.items || []).forEach(it => {
        const amt = num(it.amount) * ratio;
        const rate = num(it.gst_rate);
        const tax = amt * rate / 100;
        const k = rate.toFixed(2);
        const x = byRate[k] || (byRate[k] = { rate, taxable: 0, cgst: 0, sgst: 0, igst: 0 });
        x.taxable += amt;
        if (inter) x.igst += tax; else { x.cgst += tax / 2; x.sgst += tax / 2; }
        const ty = it.item_type || 'other';
        byType[ty] = (byType[ty] || 0) + amt;
      });
      gstTotals.bills += 1;
      gstTotals.gross += num(b.subtotal);
      gstTotals.taxable += num(b.subtotal) - num(b.discount_amount);
      gstTotals.cgst += num(b.cgst_amount);
      gstTotals.sgst += num(b.sgst_amount);
      gstTotals.igst += num(b.igst_amount);
      gstTotals.discount += num(b.discount_amount);
      gstTotals.grand_total += num(b.grand_total);
      const g = b.guest;
      return {
        billing_id: b.id,
        invoice_number: b.invoice_number,
        gst_bill_number: b.gst_bill_number,
        date: dateStr(b.reservation?.actual_check_out || b.created_at || b.createdAt),
        guest: g ? `${g.first_name || ''} ${g.last_name || ''}`.trim() : '-',
        guest_gstin: g?.gstin || null,
        company: g?.company_name || null,
        room: roomById.get(b.reservation?.room_id)?.room_number || '-',
        gross: r2(b.subtotal),
        discount: r2(b.discount_amount),
        taxable: r2(num(b.subtotal) - num(b.discount_amount)),
        cgst: r2(b.cgst_amount),
        sgst: r2(b.sgst_amount),
        igst: r2(b.igst_amount),
        grand_total: r2(b.grand_total),
      };
    });
    gstTotals.gst = gstTotals.cgst + gstTotals.sgst + gstTotals.igst;
    Object.keys(gstTotals).forEach(k => { if (k !== 'bills') gstTotals[k] = r2(gstTotals[k]); });

    // ── Outstanding (as of now) ──────────────────────────────────────
    const dueBills = await Billing.findAll({
      where: { balance_due: { [Op.gte]: 1 } },
      include: billInclude.map(i => ({ ...i })),
      order: [['id', 'DESC']],
    });
    const outstanding = dueBills
      .filter(b => !b.reservation || STAYED.includes(b.reservation.status))
      .map(b => {
        const r = b.reservation;
        const g = b.guest;
        return {
          billing_id: b.id,
          invoice_number: b.invoice_number,
          reservation_number: r?.reservation_number || null,
          guest: g ? `${g.first_name || ''} ${g.last_name || ''}`.trim() : '-',
          phone: g?.phone || null,
          room: roomById.get(r?.room_id)?.room_number || '-',
          status: r?.status || 'no_booking',
          check_out: dateStr(r?.actual_check_out || r?.check_out_date),
          source: r ? sourceLabel(String(r.source || '').toLowerCase()) : '-',
          owed_by: r && owedByOta(r.source, r.ota_payment) ? 'ota' : 'guest',
          grand_total: r2(b.grand_total),
          paid: r2(b.paid_amount),
          balance: r2(b.balance_due),
        };
      });
    const sumBal = (list) => r2(list.reduce((s, x) => s + x.balance, 0));

    // ── Summary ──────────────────────────────────────────────────────
    const dailyList = [...daily.values()].map(d => ({
      ...d,
      room_revenue: r2(d.room_revenue),
      collected: r2(d.collected),
      occupancy_pct: totalRooms ? r2(d.occupied / totalRooms * 100) : 0,
      adr: d.occupied ? r2(d.room_revenue / d.occupied) : 0,
      revpar: totalRooms ? r2(d.room_revenue / totalRooms) : 0,
      future: d.date > today,
    }));
    const roomNights = dailyList.reduce((s, d) => s + d.occupied, 0);
    const roomRevenue = dailyList.reduce((s, d) => s + d.room_revenue, 0);
    const available = totalRooms * nights.length;

    res.json({
      from: fromS,
      to: toS,
      days: nights.length,
      total_rooms: totalRooms,
      summary: {
        room_nights: roomNights,
        available_room_nights: available,
        occupancy_pct: available ? r2(roomNights / available * 100) : 0,
        room_revenue: r2(roomRevenue),
        adr: roomNights ? r2(roomRevenue / roomNights) : 0,
        revpar: available ? r2(roomRevenue / available) : 0,
        arrivals,
        departures,
        cancelled,
        no_shows: noShows,
        collected_desk: col.desk_net,
        collected_ota: r2(col.ota_payout),
        gst_collected: gstTotals.gst,
        outstanding_guest: sumBal(outstanding.filter(o => o.owed_by === 'guest')),
        outstanding_ota: sumBal(outstanding.filter(o => o.owed_by === 'ota')),
      },
      daily: dailyList,
      collections: col,
      other_receipts: otherList.map(o => ({ ...o, amount: r2(o.amount), ota_payment_ids: undefined })),
      sources: Object.values(sources)
        .map(s => ({ ...s, room_revenue: r2(s.room_revenue), adr: s.room_nights ? r2(s.room_revenue / s.room_nights) : 0 }))
        .sort((a, b) => b.bookings - a.bookings),
      room_types: Object.values(types)
        .map(t => ({
          ...t,
          room_revenue: r2(t.room_revenue),
          occupancy_pct: t.rooms ? r2(t.room_nights / (t.rooms * nights.length) * 100) : 0,
          adr: t.room_nights ? r2(t.room_revenue / t.room_nights) : 0,
        }))
        .concat(Object.keys(roomsByType).filter(k => !types[k]).map(k => ({ room_type: k, label: ROOM_TYPE_LABELS[k] || k, rooms: roomsByType[k], room_nights: 0, room_revenue: 0, occupancy_pct: 0, adr: 0 })))
        .sort((a, b) => b.room_revenue - a.room_revenue),
      gst: {
        totals: gstTotals,
        by_rate: Object.values(byRate).map(x => ({
          rate: x.rate, taxable: r2(x.taxable), cgst: r2(x.cgst), sgst: r2(x.sgst), igst: r2(x.igst), gst: r2(x.cgst + x.sgst + x.igst),
        })).sort((a, b) => a.rate - b.rate),
        by_type: Object.entries(byType).map(([type, amount]) => ({ type, amount: r2(amount) })).sort((a, b) => b.amount - a.amount),
        bills: gstRows,
      },
      outstanding,
    });
  } catch (error) {
    next(error);
  }
};

module.exports = { overview };
