/**
 * The guest's food order page (link sent on WhatsApp) and its two calls. Mounted before the
 * CORS check: the page is served from this same address, which is not in the allowed list.
 * No other site can use these calls, because they send no CORS headers.
 */
const path = require('path');
const express = require('express');
const rateLimit = require('express-rate-limit');
const food = require('../services/whatsapp/foodOrders');
const { resolveDb } = require('../services/whatsapp/inbound');
const logger = require('../utils/logger');

const router = express.Router();
const PAGE = path.join(__dirname, '../public/order.html');

router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.get('/', (req, res) => {
  res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  res.sendFile(PAGE);
});

router.use((req, res, next) => {
  req.phone = food.phoneFromToken((req.headers.authorization || '').replace(/^Bearer /, ''));
  next();
});
// Per guest, because everyone on the hotel's Wi-Fi shares one address
router.use(rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.phone || req.ip,
  message: { message: 'Too many tries. Please wait a few minutes.' },
}));
router.use((req, res, next) => {
  if (req.phone) return next();
  return res.status(401).json({ message: 'This link has expired. Send "food" to us on WhatsApp to get a new one.' });
});

const answer = (fn) => async (req, res) => {
  try {
    res.json(await fn(await resolveDb(), req));
  } catch (err) {
    if (err.status) return res.status(err.status).json({ message: err.message });
    logger.error(`Food order page failed: ${err.message}`);
    return res.status(500).json({ message: 'Something went wrong. Please try again, or contact reception.' });
  }
};

router.get('/menu', answer((db, req) => food.getMenu(db, req.phone)));
router.post('/', express.json({ limit: '20kb' }), answer((db, req) => food.placeOrder(db, req.phone, req.body)));

module.exports = router;
