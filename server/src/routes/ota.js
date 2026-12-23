const express = require('express');
const router = express.Router();
const otaController = require('../controllers/otaController');
const { authenticate, authorize } = require('../middleware/auth');

router.use(authenticate);

// OTA bookings & payouts: everyone at the desk can view; recording money is for managers
router.get('/transactions', authorize('admin', 'manager', 'front_desk'), otaController.list);
// Front desk may record payouts handed over at the desk (cash/UPI); the controller refuses bank payouts for them
router.post('/settle', authorize('admin', 'manager', 'front_desk'), otaController.settle);
router.delete('/payments/:paymentId', authorize('admin', 'manager'), otaController.removePayment);

module.exports = router;
