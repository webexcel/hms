const crypto = require('crypto');
const express = require('express');
const router = express.Router();
const { processWebhook } = require('../services/whatsapp/inbound');
const logger = require('../utils/logger');

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// GET /api/v1/webhooks/whatsapp — Meta checks the address once, when it is saved
router.get('/', (req, res) => {
  const token = process.env.WHATSAPP_VERIFY_TOKEN;
  if (token && req.query['hub.mode'] === 'subscribe' && safeEqual(req.query['hub.verify_token'], token)) {
    return res.type('text/plain').send(String(req.query['hub.challenge'] || ''));
  }
  return res.sendStatus(403);
});

// POST /api/v1/webhooks/whatsapp — guest messages and delivery updates, signed with the app secret
router.post('/', async (req, res) => {
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret) {
    logger.error('WhatsApp webhook refused: WHATSAPP_APP_SECRET is not set');
    return res.sendStatus(503);
  }
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(req.rawBody || '').digest('hex')}`;
  if (!safeEqual(req.headers['x-hub-signature-256'], expected)) return res.sendStatus(401);

  try {
    await processWebhook(req.body);
    return res.sendStatus(200);
  } catch (err) {
    logger.error(`WhatsApp webhook failed: ${err.message}`);
    return res.sendStatus(500); // Meta tries again later
  }
});

module.exports = router;
