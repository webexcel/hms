/**
 * WhatsApp messages coming IN from guests, and delivery updates for messages we sent.
 * Meta posts both to /api/v1/webhooks/whatsapp.
 */
const { Op } = require('sequelize');
const { getMasterTenant, getTenantModels } = require('../../config/connectionManager');
const { autoReply } = require('./autoReply');
const logger = require('../../utils/logger');

const RANK = { queued: 0, sent: 1, delivered: 2, read: 3 };
const MEDIA_LABEL = { image: 'Photo', video: 'Video', audio: 'Voice message', document: 'Document', sticker: 'Sticker' };

/** WhatsApp allows free-text replies only for 24 hours after the guest's last message. */
const REPLY_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * The hotel that owns this server's WhatsApp number: WHATSAPP_TENANT (hotel slug), or the
 * only active hotel. With several hotels and no WHATSAPP_TENANT we refuse to guess, because
 * a guest's message must never land in another hotel's inbox.
 */
async function resolveDb() {
  const where = { is_active: true };
  if (process.env.WHATSAPP_TENANT) where.slug = process.env.WHATSAPP_TENANT;
  const tenants = await getMasterTenant().findAll({ where, limit: 2 });
  if (tenants.length !== 1) {
    throw new Error(tenants.length
      ? 'Several active hotels: set WHATSAPP_TENANT to the slug of the hotel that owns the WhatsApp number'
      : 'No active hotel found for WhatsApp (check WHATSAPP_TENANT)');
  }
  return getTenantModels(tenants[0].db_name);
}

/** Readable text for any kind of WhatsApp message. */
function messageText(m) {
  switch (m.type) {
    case 'text': return m.text?.body || '';
    case 'button': return m.button?.text || '';
    case 'interactive': return m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || '';
    case 'reaction': return m.reaction?.emoji ? `Reacted ${m.reaction.emoji}` : 'Removed a reaction';
    case 'location': return `[Location] https://maps.google.com/?q=${m.location?.latitude},${m.location?.longitude}`;
    case 'contacts': return '[Contact card]';
    default: {
      const media = m[m.type];
      if (!MEDIA_LABEL[m.type]) return '[Unsupported message]';
      return [`[${MEDIA_LABEL[m.type]}]`, media?.filename, media?.caption].filter(Boolean).join(' ');
    }
  }
}

/** Guest with this number, however it was typed (+91 98765 43210, 098765-43210, …). */
async function findGuest(db, phone) {
  const last10 = String(phone).replace(/\D/g, '').slice(-10);
  if (last10.length < 8) return null;
  const { fn, col, where } = db.sequelize;
  const digits = [' ', '-', '(', ')'].reduce((e, ch) => fn('REPLACE', e, ch, ''), col('phone'));
  return db.Guest.findOne({ where: where(digits, { [Op.like]: `%${last10}` }), order: [['id', 'DESC']] });
}

async function saveIncoming(db, m, profileName) {
  if (!m?.id || !m.from) return;
  // Meta re-sends anything it is unsure about; wa_message_id is unique, so repeats are ignored
  if (await db.WhatsAppIncoming.findOne({ where: { wa_message_id: m.id }, attributes: ['id'] })) return;
  const guest = await findGuest(db, m.from);
  try {
    const row = await db.WhatsAppIncoming.create({
      from_phone: m.from,
      profile_name: profileName ? String(profileName).slice(0, 150) : null,
      guest_id: guest?.id || null,
      message_type: String(m.type || 'unknown').slice(0, 20),
      body: messageText(m),
      wa_message_id: m.id,
      received_at: m.timestamp ? new Date(Number(m.timestamp) * 1000) : new Date(),
    });
    await autoReply(db, m, row);
  } catch (err) {
    if (err.name !== 'SequelizeUniqueConstraintError') throw err;
  }
}

/** Sent → delivered → read, or failed. Updates can arrive out of order, so never step back. */
async function applyStatus(db, s) {
  if (!s?.id) return;
  const msg = await db.WhatsAppMessage.findOne({ where: { wa_message_id: s.id } });
  if (!msg) return;
  if (s.status === 'failed') {
    if (RANK[msg.status] >= RANK.delivered) return;
    const e = s.errors?.[0];
    const detail = e?.error_data?.details || e?.message || e?.title || 'Not delivered';
    await msg.update({ status: 'failed', error: e?.code ? `(#${e.code}) ${detail}` : detail });
  } else if (RANK[s.status] > (RANK[msg.status] ?? -1)) {
    await msg.update({ status: s.status });
  }
}

/** Handle one webhook call. Throws on a database problem so Meta sends it again. */
async function processWebhook(payload) {
  if (payload?.object !== 'whatsapp_business_account') return;
  let db;
  for (const entry of payload.entry || []) {
    for (const change of entry.changes || []) {
      const v = change.value;
      if (change.field !== 'messages' || !v) continue;
      // A Meta app can serve several numbers; only this hotel's number belongs here
      if (String(v.metadata?.phone_number_id) !== String(process.env.WHATSAPP_PHONE_ID)) {
        logger.warn('WhatsApp webhook ignored: it is for a different phone number');
        continue;
      }
      if (!db) db = await resolveDb();
      const names = Object.fromEntries((v.contacts || []).map(c => [c.wa_id, c.profile?.name]));
      for (const m of v.messages || []) await saveIncoming(db, m, names[m.from]);
      for (const s of v.statuses || []) await applyStatus(db, s);
    }
  }
}

module.exports = { processWebhook, resolveDb, messageText, REPLY_WINDOW_MS };
