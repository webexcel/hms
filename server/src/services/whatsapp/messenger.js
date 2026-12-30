/**
 * Reliable WhatsApp sending: every message is logged in whatsapp_messages, sent through
 * the job queue (retries on network/Meta errors) and uses the approved Meta template
 * set for its type in Settings → WhatsApp, falling back to plain text.
 */
const whatsapp = require('./index');
const { CATALOG, cleanParam } = require('./catalog');
const logger = require('../../utils/logger');

const KEY_PREFIX = 'wa_';
const bool = (v, dflt) => (v === undefined || v === null || v === '' ? dflt : String(v) === 'true');

/**
 * Indian numbers by default. Returns digits only with country code, or null if not usable.
 * 9876543210 / 09876543210 / +91 98765 43210 / 919876543210 → 919876543210
 */
function normalizePhone(raw) {
  if (!raw) return null;
  const str = String(raw).trim();
  const hasPlus = str.startsWith('+');
  let d = str.replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (d.length === 10 && /^[6-9]/.test(d)) return `91${d}`;
  if (d.length === 12 && /^91[6-9]/.test(d)) return d;
  if (hasPlus && !d.startsWith('91') && d.length >= 8 && d.length <= 15) return d; // foreign guest
  return null;
}

/** WhatsApp settings for this hotel (stored in hotel_settings, category "whatsapp"). */
async function getSettings(db) {
  const rows = await db.HotelSetting.findAll({ where: { category: 'whatsapp' }, raw: true });
  const v = Object.fromEntries(rows.map(r => [r.key, r.value]));
  const types = {};
  for (const [type, def] of Object.entries(CATALOG)) {
    if (def.hidden) continue;
    types[type] = {
      enabled: bool(v[`${KEY_PREFIX}${type}_on`], true),
      template: (v[`${KEY_PREFIX}${type}_tpl`] || '').trim(),
    };
  }
  return {
    enabled: bool(v.wa_enabled, false),
    auto_reply: bool(v.wa_auto_reply, false),
    food_orders: bool(v.wa_food_orders, false),
    food_from: v.wa_food_from || '',
    food_to: v.wa_food_to || '',
    language: (v.wa_language || 'en').trim(),
    staff_numbers: (v.wa_staff_numbers || '').split(',').map(s => s.trim()).filter(Boolean),
    types,
  };
}

async function saveSettings(db, { enabled, auto_reply, food_orders, food_from, food_to, language, staff_numbers, types }) {
  const { HotelSetting } = db;
  const put = async (key, value) => {
    const [row] = await HotelSetting.findOrCreate({ where: { key }, defaults: { value, category: 'whatsapp' } });
    if (row.value !== value || row.category !== 'whatsapp') await row.update({ value, category: 'whatsapp' });
  };
  if (enabled !== undefined) await put('wa_enabled', String(!!enabled));
  if (auto_reply !== undefined) await put('wa_auto_reply', String(!!auto_reply));
  if (food_orders !== undefined) await put('wa_food_orders', String(!!food_orders));
  // Both times or neither: empty means all day
  if (food_from !== undefined && food_to !== undefined) {
    const ok = [food_from, food_to].every(t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t || ''));
    await put('wa_food_from', ok ? food_from : '');
    await put('wa_food_to', ok ? food_to : '');
  }
  if (language !== undefined) await put('wa_language', String(language || 'en').trim());
  if (staff_numbers !== undefined) {
    const list = Array.isArray(staff_numbers) ? staff_numbers : String(staff_numbers).split(',');
    await put('wa_staff_numbers', list.map(s => String(s).trim()).filter(Boolean).join(','));
  }
  for (const [type, cfg] of Object.entries(types || {})) {
    if (!CATALOG[type] || CATALOG[type].hidden) continue;
    if (cfg.enabled !== undefined) await put(`${KEY_PREFIX}${type}_on`, String(!!cfg.enabled));
    if (cfg.template !== undefined) await put(`${KEY_PREFIX}${type}_tpl`, String(cfg.template || '').trim());
  }
  return getSettings(db);
}

/**
 * Log a message and hand it to the queue. Never throws — a WhatsApp problem must not
 * break a booking, payment or check-out.
 *
 * trigger: 'auto' (follows the on/off settings) | 'manual' | 'test' | 'bot' (always go out;
 * autoReply.js checks its own switch)
 * Returns the WhatsAppMessage row, or null if nothing was sent.
 */
async function queueMessage(db, { type, to, name, data = {}, guestId, reservationId, billingId, trigger = 'auto', userId }) {
  try {
    if (!db?.WhatsAppMessage || !CATALOG[type]) return null;
    if (!whatsapp.isEnabled()) return null; // no Meta credentials on this server

    if (trigger === 'auto') {
      const s = await getSettings(db);
      if (!s.enabled || !s.types[type]?.enabled) return null;
    }

    const phone = normalizePhone(to);
    let body = null;
    try { body = CATALOG[type].text(data); } catch { /* preview only */ }

    const msg = await db.WhatsAppMessage.create({
      message_type: type,
      recipient_phone: phone || String(to || '').slice(0, 20),
      recipient_name: name || data.guestName || null,
      guest_id: guestId || null,
      reservation_id: reservationId || null,
      billing_id: billingId || null,
      data,
      body,
      status: phone ? 'queued' : 'failed',
      error: phone ? null : 'Not a valid mobile number',
      trigger,
      created_by: userId || null,
    });
    if (phone) dispatch(db, msg.id);
    return msg;
  } catch (err) {
    logger.error(`WhatsApp ${type} could not be queued: ${err.message}`);
    return null;
  }
}

/** Send through the Bull queue when Redis is up; otherwise send straight away (one try). */
function dispatch(db, messageId) {
  const queue = require('../queue');
  const q = queue.whatsappQueue;
  const dbName = db.sequelize.config.database;
  const direct = () => setImmediate(() => deliver(db, messageId, { final: true }).catch(() => {}));
  if (!q) return direct();
  q.add({ dbName, messageId }, { attempts: 4, backoff: { type: 'exponential', delay: 30000 } })
    .catch((err) => { logger.warn(`WhatsApp queue unavailable (${err.message}), sending directly`); direct(); });
}

function metaError(err) {
  const e = err.response?.data?.error;
  if (!e) return err.message;
  const details = e.error_data?.details;
  return [e.code ? `(#${e.code})` : null, e.message, details && details !== e.message ? `— ${details}` : null]
    .filter(Boolean).join(' ');
}

/**
 * Send one logged message. On a temporary failure (network, Meta 5xx, rate limit) it throws
 * so the queue retries, unless `final`; permanent failures are marked failed at once.
 */
async function deliver(db, messageId, { final = true } = {}) {
  const msg = await db.WhatsAppMessage.findByPk(messageId);
  if (!msg || ['sent', 'delivered', 'read'].includes(msg.status)) return;
  const def = CATALOG[msg.message_type];
  if (!def) return msg.update({ status: 'failed', error: `Unknown message type ${msg.message_type}` });

  const settings = await getSettings(db);
  const tpl = def.fixedTemplate
    || (settings.types[msg.message_type]?.template ? { name: settings.types[msg.message_type].template, language: settings.language } : null);

  try {
    let res;
    if (tpl) {
      const params = def.params(msg.data || {}).map(cleanParam);
      const components = params.length
        ? [{ type: 'body', parameters: params.map(text => ({ type: 'text', text })) }]
        : [];
      res = await whatsapp.sendTemplateMessage(msg.recipient_phone, tpl.name, tpl.language, components);
    } else if (def.buttons) {
      res = await whatsapp.sendButtons(msg.recipient_phone, msg.body || def.text(msg.data || {}), def.buttons);
    } else {
      res = await whatsapp.sendTextMessage(msg.recipient_phone, msg.body || def.text(msg.data || {}));
    }
    if (!res) throw Object.assign(new Error('WhatsApp is not configured on this server'), { permanent: true });
    await msg.update({
      status: 'sent',
      wa_message_id: res.messages?.[0]?.id || null,
      template_name: tpl?.name || null,
      sent_at: new Date(),
      attempts: msg.attempts + 1,
      error: null,
    });
  } catch (err) {
    const status = err.response?.status;
    const temporary = !err.permanent && (!status || status >= 500 || status === 429);
    const retry = temporary && !final;
    await msg.update({
      status: retry ? 'queued' : 'failed',
      error: (retry ? 'Retrying: ' : '') + metaError(err),
      template_name: tpl?.name || null,
      attempts: msg.attempts + 1,
    });
    if (retry) throw err;
  }
}

module.exports = { normalizePhone, getSettings, saveSettings, queueMessage, dispatch, deliver };
