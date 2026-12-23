const express = require('express');
const router = express.Router();
const c = require('../controllers/whatsappController');
const { authenticate, authorize } = require('../middleware/auth');

router.use(authenticate);

const desk = authorize('admin', 'manager', 'front_desk');
const managers = authorize('admin', 'manager');

router.get('/settings', desk, c.getSettings);
router.put('/settings', managers, c.updateSettings);
router.post('/test', managers, c.sendTest);
router.get('/messages', desk, c.listMessages);
router.post('/messages/:id/resend', desk, c.resend);
router.post('/send', desk, c.sendManual);

module.exports = router;
