const { Op } = require('sequelize');
const dayjs = require('dayjs');
const whatsapp = require('../services/whatsapp');
const { CATALOG } = require('../services/whatsapp/catalog');
const messenger = require('../services/whatsapp/messenger');

const mask = (s) => (s ? `••••${String(s).slice(-4)}` : null);
const guestName = (g) => (g ? `${g.first_name || ''} ${g.last_name || ''}`.trim() : '');

// GET /whatsapp/settings — connection status, switches, template names and suggested template text
const getSettings = async (req, res, next) => {
  try {
    const settings = await messenger.getSettings(req.db);
    const types = Object.entries(CATALOG)
      .filter(([, d]) => !d.hidden)
      .map(([type, d]) => ({
        type,
        label: d.label,
        audience: d.audience,
        when: d.when,
        suggested: d.suggested,
        param_count: (d.suggested.match(/\{\{\d+\}\}/g) || []).length,
        ...settings.types[type],
      }));
    res.json({
      connected: whatsapp.isEnabled(),
      phone_number_id: mask(process.env.WHATSAPP_PHONE_ID),
      business_id: mask(process.env.WHATSAPP_BUSINESS_ID),
      enabled: settings.enabled,
      auto_reply: settings.auto_reply,
      food_orders: settings.food_orders,
      food_from: settings.food_from,
      food_to: settings.food_to,
      food_page_ready: !!process.env.PUBLIC_API_URL,
      language: settings.language,
      staff_numbers: settings.staff_numbers,
      types,
    });
  } catch (error) {
    next(error);
  }
};

// PUT /whatsapp/settings
const updateSettings = async (req, res, next) => {
  try {
    const { enabled, auto_reply, food_orders, food_from, food_to, language, staff_numbers, types } = req.body;
    const typeMap = Array.isArray(types)
      ? Object.fromEntries(types.map(t => [t.type, { enabled: t.enabled, template: t.template }]))
      : types;
    await messenger.saveSettings(req.db, { enabled, auto_reply, food_orders, food_from, food_to, language, staff_numbers, types: typeMap });
    return getSettings(req, res, next);
  } catch (error) {
    next(error);
  }
};

// GET /whatsapp/messages?status=&type=&search=&from=&to=&page=&limit=
const listMessages = async (req, res, next) => {
  try {
    const { WhatsAppMessage, Reservation, User } = req.db;
    const { status, type, search, from, to } = req.query;
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));

    const where = {};
    if (type) where.message_type = type;
    if (from || to) {
      where.created_at = {};
      if (from) where.created_at[Op.gte] = dayjs(from).startOf('day').toDate();
      if (to) where.created_at[Op.lte] = dayjs(to).endOf('day').toDate();
    }
    if (search) {
      const q = `%${String(search).trim()}%`;
      where[Op.or] = [
        { recipient_name: { [Op.like]: q } },
        { recipient_phone: { [Op.like]: q } },
        { '$reservation.reservation_number$': { [Op.like]: q } },
      ];
    }
    // Counts by status for the filter chips (same filters, any status)
    const countRows = await WhatsAppMessage.findAll({
      where,
      include: [{ model: Reservation, as: 'reservation', attributes: [] }],
      attributes: ['status', [WhatsAppMessage.sequelize.fn('COUNT', WhatsAppMessage.sequelize.col('WhatsAppMessage.id')), 'n']],
      group: ['status'],
      raw: true,
    });
    const counts = Object.fromEntries(countRows.map(r => [r.status, Number(r.n)]));

    if (status) where.status = status;
    const { rows, count } = await WhatsAppMessage.findAndCountAll({
      where,
      include: [
        { model: Reservation, as: 'reservation', attributes: ['id', 'reservation_number'] },
        { model: User, as: 'creator', attributes: ['id', 'full_name', 'username'] },
      ],
      order: [['created_at', 'DESC']],
      limit,
      offset: (page - 1) * limit,
      distinct: true,
    });

    res.json({
      messages: rows.map(m => ({ ...m.toJSON(), label: CATALOG[m.message_type]?.label || m.message_type })),
      total: count,
      page,
      limit,
      counts,
      connected: whatsapp.isEnabled(),
    });
  } catch (error) {
    next(error);
  }
};

// POST /whatsapp/messages/:id/resend
const resend = async (req, res, next) => {
  try {
    if (!whatsapp.isEnabled()) return res.status(400).json({ message: 'WhatsApp is not connected on this server' });
    const msg = await req.db.WhatsAppMessage.findByPk(req.params.id);
    if (!msg) return res.status(404).json({ message: 'Message not found' });
    if (msg.status === 'queued') return res.status(400).json({ message: 'This message is already waiting to be sent' });
    const phone = messenger.normalizePhone(req.body?.phone || msg.recipient_phone);
    if (!phone) return res.status(400).json({ message: 'Not a valid mobile number' });

    await msg.update({ status: 'queued', error: null, recipient_phone: phone, wa_message_id: null, sent_at: null, trigger: 'resend' });
    messenger.dispatch(req.db, msg.id);
    res.json(msg);
  } catch (error) {
    next(error);
  }
};

// POST /whatsapp/test { phone } — sends Meta's pre-approved hello_world template
const sendTest = async (req, res, next) => {
  try {
    if (!whatsapp.isEnabled()) return res.status(400).json({ message: 'WhatsApp is not connected on this server' });
    if (!messenger.normalizePhone(req.body?.phone)) return res.status(400).json({ message: 'Enter a valid mobile number' });
    const msg = await messenger.queueMessage(req.db, {
      type: 'test', to: req.body.phone, name: 'Test', trigger: 'test', userId: req.user.id,
    });
    res.status(201).json(msg);
  } catch (error) {
    next(error);
  }
};

/** Message data for a reservation (whole group when it is a group booking). */
async function reservationData(db, reservationId) {
  const { Reservation, Guest, Room } = db;
  const r = await Reservation.findByPk(reservationId, { include: [{ model: Guest, as: 'guest' }, { model: Room, as: 'room' }] });
  if (!r) return null;
  let rooms = [r];
  if (r.group_id) {
    rooms = await Reservation.findAll({
      where: { group_id: r.group_id, status: { [Op.ne]: 'cancelled' } },
      include: [{ model: Room, as: 'room' }],
      order: [['is_group_primary', 'DESC'], ['id', 'ASC']],
    });
    if (!rooms.length) rooms = [r];
  }
  const total = rooms.reduce((s, x) => s + (parseFloat(x.total_amount) || 0), 0);
  return {
    reservation: r,
    data: {
      guestName: guestName(r.guest),
      reservationNumber: rooms.length > 1 ? `${r.reservation_number} (Group: ${rooms.length} rooms)` : r.reservation_number,
      checkIn: dayjs(r.check_in_date).format('DD MMM YYYY'),
      checkOut: dayjs(r.check_out_date).format('DD MMM YYYY'),
      roomType: rooms.length > 1
        ? `Rooms ${rooms.map(x => x.room?.room_number).filter(Boolean).join(', ')}`
        : [r.room?.room_type, r.room?.room_number ? `Room ${r.room.room_number}` : null].filter(Boolean).join(', ') || '-',
      totalAmount: Math.round(total * 100) / 100,
    },
  };
}

// POST /whatsapp/send { type: 'booking_confirmation', reservation_id } | { type: 'bill_summary', billing_id }; optional phone
const sendManual = async (req, res, next) => {
  try {
    if (!whatsapp.isEnabled()) return res.status(400).json({ message: 'WhatsApp is not connected on this server' });
    const { type, reservation_id, billing_id, phone } = req.body || {};
    let payload;

    if (type === 'booking_confirmation') {
      const found = await reservationData(req.db, reservation_id);
      if (!found) return res.status(404).json({ message: 'Reservation not found' });
      const { reservation: r, data } = found;
      payload = { to: phone || r.guest?.phone, name: data.guestName, data, guestId: r.guest_id, reservationId: r.id };
    } else if (type === 'bill_summary') {
      const { Billing, Guest } = req.db;
      const b = await Billing.findByPk(billing_id, { include: [{ model: Guest, as: 'guest' }] });
      if (!b) return res.status(404).json({ message: 'Bill not found' });
      const data = {
        guestName: guestName(b.guest) || 'Guest',
        invoiceNumber: b.invoice_number,
        total: parseFloat(b.grand_total) || 0,
        paid: parseFloat(b.paid_amount) || 0,
        balance: Math.max(0, parseFloat(b.balance_due) || 0),
      };
      payload = { to: phone || b.guest?.phone, name: data.guestName, data, guestId: b.guest_id, reservationId: b.reservation_id, billingId: b.id };
    } else {
      return res.status(400).json({ message: 'Unknown message type' });
    }

    if (!payload.to) return res.status(400).json({ message: 'The guest has no mobile number' });
    if (!messenger.normalizePhone(payload.to)) return res.status(400).json({ message: `${payload.to} is not a valid mobile number` });

    const msg = await messenger.queueMessage(req.db, { type, ...payload, trigger: 'manual', userId: req.user.id });
    if (!msg) return res.status(500).json({ message: 'Could not queue the message' });
    res.status(201).json(msg);
  } catch (error) {
    next(error);
  }
};

module.exports = { getSettings, updateSettings, listMessages, resend, sendTest, sendManual };
