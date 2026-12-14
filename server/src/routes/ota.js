const express = require('express');
const router = express.Router();
const otaController = require('../controllers/otaController');
const { authenticate, authorize } = require('../middleware/auth');

router.use(authenticate);

// OTA bookings & payouts: everyone at the desk can view; recording money is for managers
router.get('/transactions', authorize('admin', 'manager', 'front_desk'), otaController.list);
router.post('/settle', authorize('admin', 'manager'), otaController.settle);
router.delete('/payments/:paymentId', authorize('admin', 'manager'), otaController.removePayment);

module.exports = router;
