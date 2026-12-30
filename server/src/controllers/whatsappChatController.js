const { Op } = require('sequelize');
const whatsapp = require('../services/whatsapp');
const messenger = require('../services/whatsapp/messenger');
const { REPLY_WINDOW_MS } = require('../services/whatsapp/inbound');

const THREAD_LIMIT = 200;
const personName = (g) => (g ? `${g.first_name || ''} ${g.last_name || ''}`.trim() : '');
const digits = (p) => String(p || '').replace(/\D/g, '');
const replyUntil = (receivedAt) => new Date(new Date(receivedAt).getTime() + REPLY_WINDOW_MS);

// GET /whatsapp/unread — for the header badge
const unread = async (req, res, next) => {
  try {
    res.json({ unread: await req.db.WhatsAppIncoming.count({ where: { read_at: null } }) });
  } catch (error) {
    next(error);
  }
};

// GET /whatsapp/chats — people who have written to the hotel, newest first
const listChats = async (req, res, next) => {
  try {
    const { WhatsAppIncoming, Guest, Reservation, Room, sequelize } = req.db;
    const { fn, col, literal } = sequelize;
    const groups = await WhatsAppIncoming.findAll({
      attributes: [
        'from_phone',
        [fn('MAX', col('id')), 'last_id'],
        [fn('SUM', literal('CASE WHEN read_at IS NULL THEN 1 ELSE 0 END')), 'unread'],
      ],
      group: ['from_phone'],
      order: [[literal('last_id'), 'DESC']],
      limit: 200,
      raw: true,
    });
    const last = await WhatsAppIncoming.findAll({ where: { id: groups.map(g => g.last_id) } });
    const byId = new Map(last.map(m => [m.id, m]));

    const guestIds = [...new Set(last.map(m => m.guest_id).filter(Boolean))];
    const guests = await Guest.findAll({ where: { id: guestIds }, attributes: ['id', 'first_name', 'last_name'] });
    const guestById = new Map(guests.map(g => [g.id, g]));
    const stays = await Reservation.findAll({
      where: { guest_id: guestIds, status: 'checked_in' },
      attributes: ['id', 'guest_id'],
      include: [{ model: Room, as: 'room', attributes: ['room_number'] }],
    });
    const roomsByGuest = {};
    for (const s of stays) if (s.room) (roomsByGuest[s.guest_id] ||= []).push(s.room.room_number);

    res.json({
      connected: whatsapp.isEnabled(),
      chats: groups.map((g) => {
        const m = byId.get(g.last_id);
        return {
          phone: g.from_phone,
          name: personName(guestById.get(m.guest_id)) || m.profile_name || null,
          guest_id: m.guest_id,
          rooms: roomsByGuest[m.guest_id] || [],
          last_message: m.body,
          last_at: m.received_at,
          reply_until: replyUntil(m.received_at),
          unread: Number(g.unread),
        };
      }),
    });
  } catch (error) {
    next(error);
  }
};

// GET /whatsapp/chats/:phone — both sides of one conversation, oldest first
const getChat = async (req, res, next) => {
  try {
    const { WhatsAppIncoming, WhatsAppMessage, User } = req.db;
    const phone = digits(req.params.phone);
    const [incoming, outgoing] = await Promise.all([
      WhatsAppIncoming.findAll({ where: { from_phone: phone }, order: [['id', 'DESC']], limit: THREAD_LIMIT }),
      WhatsAppMessage.findAll({
        where: { recipient_phone: phone },
        include: [{ model: User, as: 'creator', attributes: ['id', 'full_name', 'username'] }],
        order: [['id', 'DESC']],
        limit: THREAD_LIMIT,
      }),
    ]);
    const messages = [
      ...incoming.map(m => ({ key: `in-${m.id}`, direction: 'in', body: m.body, at: m.received_at })),
      ...outgoing.map(m => ({
        key: `out-${m.id}`,
        direction: 'out',
        body: m.body,
        at: m.sent_at || m.created_at || m.createdAt,
        status: m.status,
        error: m.error,
        by: m.creator ? (m.creator.full_name || m.creator.username) : (m.trigger === 'bot' ? 'Automatic reply' : null),
      })),
    ].sort((a, b) => new Date(a.at) - new Date(b.at)).slice(-THREAD_LIMIT);

    res.json({
      messages,
      last_incoming_id: incoming[0]?.id || null,
      reply_until: incoming[0] ? replyUntil(incoming[0].received_at) : null,
    });
  } catch (error) {
    next(error);
  }
};

// POST /whatsapp/chats/:phone/read { up_to_id } — only what the staff member has actually seen
const markRead = async (req, res, next) => {
  try {
    const upTo = parseInt(req.body?.up_to_id, 10);
    if (!upTo) return res.status(400).json({ message: 'up_to_id is required' });
    await req.db.WhatsAppIncoming.update(
      { read_at: new Date(), read_by: req.user.id },
      { where: { from_phone: digits(req.params.phone), read_at: null, id: { [Op.lte]: upTo } } },
    );
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
};

// POST /whatsapp/chats/:phone/reply { text }
const reply = async (req, res, next) => {
  try {
    if (!whatsapp.isEnabled()) return res.status(400).json({ message: 'WhatsApp is not connected on this server' });
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ message: 'Type a message first' });
    if (text.length > 4096) return res.status(400).json({ message: 'The message is too long (4096 characters at most)' });

    const phone = digits(req.params.phone);
    const last = await req.db.WhatsAppIncoming.findOne({
      where: { from_phone: phone },
      order: [['id', 'DESC']],
      include: [{ model: req.db.Guest, as: 'guest', attributes: ['id', 'first_name', 'last_name'] }],
    });
    if (!last) return res.status(404).json({ message: 'This person has not written to the hotel' });
    if (replyUntil(last.received_at) <= new Date()) {
      return res.status(400).json({ message: 'More than 24 hours since the guest last wrote. WhatsApp allows a reply only after they write again.' });
    }

    const msg = await messenger.queueMessage(req.db, {
      type: 'chat_reply',
      to: `+${phone}`, // already has its country code, also for foreign guests
      name: personName(last.guest) || last.profile_name,
      data: { text },
      guestId: last.guest_id,
      trigger: 'manual',
      userId: req.user.id,
    });
    if (!msg) return res.status(500).json({ message: 'Could not send the message' });
    res.status(201).json(msg);
  } catch (error) {
    next(error);
  }
};

module.exports = { unread, listChats, getChat, markRead, reply };
