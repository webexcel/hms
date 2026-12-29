/**
 * Automatic replies to guests: a welcome menu with three buttons, and the answer to each.
 * Off until a manager turns it on in WhatsApp → Settings.
 */
const { Op } = require('sequelize');
const messenger = require('./messenger');
const { CATALOG } = require('./catalog');
const { currentStays } = require('./guestStays');
const foodOrders = require('./foodOrders');
const { answerFor, topicsIn } = require('./questions');
const { owedByOta } = require('../../utils/groupPayments');
const logger = require('../../utils/logger');

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_AGE_MS = 60 * 60 * 1000; // Meta can deliver late after an outage; don't answer old messages

const BUTTONS = CATALOG.auto_menu.buttons;
const MENU_WORDS = ['menu', 'help'];
const FOOD_WORDS = ['food', 'food menu', 'order food', 'order'];
// Start of the message the website's WhatsApp button fills in (website/src/components/layout/WhatsAppButton.jsx)
const WEBSITE_TEXT = 'hello, i have a question about hotel udhayam international';
const BILL_AT_DESK = 'Our reception team will help you with your bill and reply here shortly.';

const rs = (n) => `Rs. ${(Math.round(n * 100) / 100).toLocaleString('en-IN')}`;

/** What the guest chose: a tapped button, or the same words typed. */
function chosenAction(m) {
  const id = m.interactive?.button_reply?.id;
  if (BUTTONS.some(b => b.id === id)) return id;
  if (m.type !== 'text') return null;
  const text = String(m.text?.body || '').trim().toLowerCase().replace(/[.!?]+$/, '');
  if (MENU_WORDS.includes(text)) return 'menu';
  if (FOOD_WORDS.includes(text)) return 'menu_service';
  return BUTTONS.find(b => b.title.toLowerCase() === text)?.id || null;
}

const fromWebsite = (m) => m.type === 'text' && String(m.text?.body || '').trim().toLowerCase().startsWith(WEBSITE_TEXT);

/** The bill as text, or null when reception should answer instead. */
async function billText(db, { guestIds, stays }) {
  if (!stays.length || stays.some(s => !s.billing || !(parseFloat(s.billing.grand_total) > 0))) return null;
  // The booking site may have collected the money, so the bill is not what the guest owes
  if (stays.some(s => owedByOta(s.source, s.ota_payment))) return null;
  // In a group one person usually pays for everyone; only show it if all rooms are this guest's
  const groupIds = [...new Set(stays.map(s => s.group_id).filter(Boolean))];
  if (groupIds.length) {
    const others = await db.Reservation.count({
      where: { group_id: groupIds, status: { [Op.ne]: 'cancelled' }, guest_id: { [Op.notIn]: guestIds } },
    });
    if (others) return null;
  }

  const sum = (key) => stays.reduce((s, x) => s + (parseFloat(x.billing[key]) || 0), 0);
  const total = sum('grand_total');
  const paid = sum('paid_amount');
  const balance = Math.round((total - paid) * 100) / 100;
  const rooms = stays.map(s => s.room?.room_number).filter(Boolean).join(', ');
  return [
    `Your bill so far${rooms ? ` (Room ${rooms})` : ''}:`,
    '',
    `Total: ${rs(total)}`,
    `Paid: ${rs(paid)}`,
    balance > 0 ? `Balance due: ${rs(balance)}` : balance < 0 ? `Paid extra: ${rs(-balance)}` : 'Balance due: Nil',
    '',
    'Charges not yet added, such as recent food orders, can still change this. Reception will give you the final bill at check-out.',
  ].join('\n');
}

const menuInProgress = new Set(); // two messages sent together must not bring two menus

async function handle(db, m, row) {
  const settings = await messenger.getSettings(db);
  if (!settings.auto_reply) return;
  if (Date.now() - new Date(row.received_at).getTime() > MAX_AGE_MS) return;

  const phone = row.from_phone;
  const send = (type, data) => messenger.queueMessage(db, {
    type, data, to: `+${phone}`, name: row.profile_name, guestId: row.guest_id, trigger: 'bot',
  });
  const action = chosenAction(m);

  if (action === 'menu_service') {
    const { stays } = await currentStays(db, phone);
    const rooms = stays.map(s => s.room?.room_number).filter(Boolean).join(', ');
    const link = rooms && foodOrders.orderLink(phone);
    if (link && settings.food_orders) {
      if (foodOrders.isOpen(settings)) {
        const sent = await send('auto_answer', {
          text: `See our menu and order food to Room ${rooms} here:\n${link}\n\nThis link is only for you, so please don't share it. For anything else, such as towels or water, type it here and our team will reply.`,
        });
        // Fully answered; anything the guest types next shows as unread
        if (sent) await row.update({ read_at: new Date() });
      } else {
        await send('auto_answer', {
          text: `Our kitchen takes orders from ${foodOrders.hoursText(settings)}. For anything else, please type what you need for Room ${rooms} and our team will reply here.`,
        });
      }
      return;
    }
    await send('auto_answer', {
      text: rooms
        ? `Please type what you need for Room ${rooms}, for example towels, water or a food order. Our team will reply here.`
        : 'Please type your room number and what you need. Our team will reply here.',
    });
    return;
  }
  if (action === 'menu_bill') {
    const bill = await billText(db, await currentStays(db, phone));
    const sent = await send('auto_answer', { text: bill || BILL_AT_DESK });
    // Fully answered, so staff don't need to open it
    if (bill && sent) await row.update({ read_at: new Date() });
    return;
  }
  if (action === 'menu_reception') {
    await send('auto_answer', { text: 'Reception has your message and will reply here. Please type your question.' });
    return;
  }

  if (!action && !fromWebsite(m) && topicsIn(m).length) {
    // Don't talk over staff who are in the middle of a conversation with this guest
    const staffActive = await db.WhatsAppMessage.count({
      where: { recipient_phone: phone, message_type: 'chat_reply', created_at: { [Op.gte]: new Date(Date.now() - 60 * 60 * 1000) } },
    });
    if (staffActive) return;
    const answer = answerFor(m, (await currentStays(db, phone)).stays);
    if (answer) {
      await send('auto_answer', { text: answer });
      return;
    }
  }

  // The menu goes out on request, or once when a conversation starts. Never into a chat
  // where the guest got the menu or a staff reply in the last 24 hours.
  if (menuInProgress.has(phone)) return;
  menuInProgress.add(phone);
  try {
    const sentToday = (types) => db.WhatsAppMessage.count({
      where: {
        recipient_phone: phone,
        message_type: types,
        status: { [Op.ne]: 'failed' }, // the guest never saw a failed one
        created_at: { [Op.gte]: new Date(Date.now() - DAY_MS) },
      },
    });
    // Website visitors are asking about a stay, so they get a welcome instead of the guest menu.
    // The message stays unread: reception answers the enquiry.
    if (fromWebsite(m) && !(await currentStays(db, phone)).stays.length) {
      if (!(await sentToday(['auto_welcome', 'chat_reply']))) await send('auto_welcome', {});
      return;
    }
    if (action !== 'menu' && await sentToday(['auto_menu', 'auto_welcome', 'chat_reply'])) return;
    await send('auto_menu', {});
  } finally {
    menuInProgress.delete(phone);
  }
}

/** Never throws: the guest's message is already saved, and staff can still answer it. */
async function autoReply(db, m, row) {
  try {
    await handle(db, m, row);
  } catch (err) {
    logger.error(`WhatsApp automatic reply failed: ${err.message}`);
  }
}

module.exports = { autoReply };
