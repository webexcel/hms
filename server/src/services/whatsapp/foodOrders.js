/**
 * Food orders from guests: a private link sent on WhatsApp opens the menu page, and the
 * order lands in the Restaurant screen as a pending room-service order.
 */
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { jwtSecret } = require('../../config/auth');
const messenger = require('./messenger');
const { currentStays } = require('./guestStays');
const logger = require('../../utils/logger');

const PREFIX = 'WA-'; // order numbers of guest orders start with this
const MAX_QTY = 20;
const MAX_LINES = 40;
const MAX_PENDING = 5;

// Own key, so an order link can never be used as a staff login (or the other way round)
const linkSecret = () => crypto.createHmac('sha256', jwtSecret).update('whatsapp-food-order').digest('hex');

const fail = (status, message) => Object.assign(new Error(message), { status });

/** Private link for this phone, or null when the server's public address is not set. */
function orderLink(phone) {
  const base = (process.env.PUBLIC_API_URL || '').trim().replace(/\/+$/, '');
  if (!base) return null;
  // After the #, so the token never reaches server logs
  return `${base}/order#${jwt.sign({ phone }, linkSecret(), { expiresIn: '24h' })}`;
}

/** The phone a link was made for, or null. */
function phoneFromToken(token) {
  try {
    return jwt.verify(String(token || ''), linkSecret(), { algorithms: ['HS256'] }).phone || null;
  } catch {
    return null;
  }
}

/** Ordering hours are hotel (India) time, whatever the server's clock is set to. */
function isOpen({ food_from: from, food_to: to }, now = new Date()) {
  if (!from || !to || from === to) return true;
  const t = now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
  return from < to ? t >= from && t < to : t >= from || t < to;
}

const clock = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
};
const hoursText = (s) => `${clock(s.food_from)} to ${clock(s.food_to)}`;

/** Who is ordering. Checked on every request, so a link stops working at check-out. */
async function guestContext(db, phone) {
  const settings = await messenger.getSettings(db);
  if (!settings.food_orders) throw fail(403, 'Online food orders are off at the moment. Please contact reception.');
  const { stays } = await currentStays(db, phone);
  const rooms = stays.filter(s => s.room).map(s => ({ id: s.room.id, number: s.room.room_number, guest_id: s.guest_id }));
  if (!rooms.length) throw fail(403, 'This link works only during your stay. Please contact reception.');
  return { settings, rooms };
}

async function getMenu(db, phone) {
  const { settings, rooms } = await guestContext(db, phone);
  const items = await db.MenuItem.findAll({
    where: { is_available: true },
    attributes: ['id', 'name', 'category', 'price', 'is_veg', 'description'],
    order: [['category', 'ASC'], ['name', 'ASC']],
  });
  return {
    open: isOpen(settings),
    hours: settings.food_from && settings.food_to ? hoursText(settings) : null,
    rooms: rooms.map(({ id, number }) => ({ id, number })),
    items: items.map(i => ({
      id: i.id, name: i.name, category: i.category, price: parseFloat(i.price), veg: !!i.is_veg, description: i.description || '',
    })),
  };
}

const receipt = (o) => ({ order_number: o.order_number, total: parseFloat(o.total) });

/**
 * Place an order. Prices always come from the menu, never from the page.
 * `key` is made by the page once per order, so a double tap or a retry gives one order.
 */
async function placeOrder(db, phone, { key, room_id, items, note, total: shownTotal } = {}) {
  if (!/^[\w-]{16,64}$/.test(String(key || ''))) throw fail(400, 'Please open the link again.');
  const { settings, rooms } = await guestContext(db, phone);
  const order_number = PREFIX + crypto.createHash('sha256').update(`${phone}:${key}`).digest('hex').slice(0, 12).toUpperCase();
  const { RestaurantOrder, RestaurantOrderItem, MenuItem } = db;
  const already = await RestaurantOrder.findOne({ where: { order_number } });
  if (already) return receipt(already);

  if (!isOpen(settings)) throw fail(409, `Our kitchen takes orders from ${hoursText(settings)}.`);
  const room = rooms.find(r => r.id === Number(room_id));
  if (!room) throw fail(400, 'Please choose your room.');

  const qty = new Map();
  if (!Array.isArray(items) || !items.length || items.length > MAX_LINES) throw fail(400, 'Please choose at least one item.');
  for (const it of items) {
    const id = Number(it?.id);
    const q = Number(it?.quantity);
    if (!Number.isInteger(id) || !Number.isInteger(q) || q < 1 || q > MAX_QTY || qty.has(id)) {
      throw fail(400, `Please choose between 1 and ${MAX_QTY} of each item.`);
    }
    qty.set(id, q);
  }
  const menu = await MenuItem.findAll({ where: { id: [...qty.keys()], is_available: true } });
  if (menu.length !== qty.size) throw fail(409, 'Something you chose has just run out. Please check your order again.');

  const lines = menu.map((m) => {
    const unit_price = parseFloat(m.price);
    const quantity = qty.get(m.id);
    return { menu_item_id: m.id, item_name: m.name, quantity, unit_price, amount: Math.round(unit_price * quantity * 100) / 100 };
  });
  const total = Math.round(lines.reduce((s, l) => s + l.amount, 0) * 100) / 100;
  if (Math.abs(total - Number(shownTotal)) > 0.01 || !Number.isFinite(Number(shownTotal))) {
    throw fail(409, 'A price has just changed. Please check your order again.');
  }
  const pending = await RestaurantOrder.count({ where: { room_id: room.id, guest_id: room.guest_id, status: 'pending' } });
  if (pending >= MAX_PENDING) throw fail(429, 'You already have several orders waiting. Please contact reception to add more.');

  let order;
  try {
    order = await db.sequelize.transaction(async (transaction) => {
      const o = await RestaurantOrder.create({
        order_number,
        order_type: 'room_service',
        room_id: room.id,
        guest_id: room.guest_id,
        status: 'pending',
        subtotal: total,
        tax_amount: 0, // same as orders entered by staff: menu prices are final
        total,
        notes: String(note || '').trim().slice(0, 300) || null,
        posted_to_room: false,
      }, { transaction });
      await RestaurantOrderItem.bulkCreate(lines.map(l => ({ ...l, order_id: o.id })), { transaction });
      return o;
    });
  } catch (err) {
    if (err.name !== 'SequelizeUniqueConstraintError') throw err;
    return receipt(await RestaurantOrder.findOne({ where: { order_number } })); // the other tap won
  }
  logger.info(`WhatsApp food order ${order_number} for room ${room.number}`);
  await messenger.queueMessage(db, {
    type: 'auto_answer',
    to: `+${phone}`,
    guestId: room.guest_id,
    trigger: 'bot',
    data: {
      text: [
        `We have received your order for Room ${room.number}:`,
        '',
        ...lines.map(l => `${l.quantity} x ${l.item_name}`),
        '',
        `Total: Rs. ${total.toLocaleString('en-IN')} (added to your room bill)`,
        `Order no: ${order_number}`,
        '',
        'To change or cancel it, please message or call reception straight away.',
      ].join('\n'),
    },
  });
  return receipt(order);
}

/** Tell the guest when staff turn down an order that was still waiting. */
async function notifyDeclined(db, order) {
  if (!order.order_number.startsWith(PREFIX) || !order.guest_id) return;
  const guest = await db.Guest.findByPk(order.guest_id, { attributes: ['id', 'phone'] });
  if (!guest?.phone) return;
  await messenger.queueMessage(db, {
    type: 'auto_answer',
    to: guest.phone,
    guestId: guest.id,
    trigger: 'bot',
    data: { text: `Sorry, your food order ${order.order_number} was cancelled and will not be charged. Please message or call reception if you need help.` },
  });
}

module.exports = { PREFIX, orderLink, phoneFromToken, isOpen, hoursText, getMenu, placeOrder, notifyDeclined };
