const express = require('express');
const router = express.Router();
const { authenticate, authorize } = require('../middleware/auth');
const {
  listOrders,
  guestPending,
  createOrder,
  updateOrder,
  postToRoom,
  payOrder,
  updatePaymentMethod,
  cancelOrder,
  listMenu,
  createMenuItem,
  updateMenuItem,
  updateMenuAvailability,
  deleteMenuItem,
} = require('../controllers/restaurantController');

// All routes require authentication
router.use(authenticate);

// Order routes
router.get('/orders', listOrders);
router.get('/orders/guest-pending', authorize('admin', 'manager', 'restaurant'), guestPending);
router.post('/orders', authorize('admin', 'manager', 'restaurant'), createOrder);
router.put('/orders/:id', authorize('admin', 'manager', 'restaurant'), updateOrder);
router.put('/orders/:id/status', authorize('admin', 'manager', 'restaurant'), updateOrder);
router.put('/orders/:id/post-to-room', authorize('admin', 'manager', 'restaurant'), postToRoom);
router.put('/orders/:id/pay', authorize('admin', 'manager', 'restaurant'), payOrder);
router.put('/orders/:id/cancel', authorize('admin'), cancelOrder);
router.put('/orders/:id/payment-method', authorize('admin', 'manager', 'restaurant'), updatePaymentMethod);

// Menu routes
router.get('/menu', listMenu);
router.post('/menu', authorize('admin'), createMenuItem);
router.put('/menu/:id/availability', authorize('admin', 'manager', 'restaurant'), updateMenuAvailability);
router.put('/menu/:id', authorize('admin'), updateMenuItem);
router.delete('/menu/:id', authorize('admin'), deleteMenuItem);

module.exports = router;
