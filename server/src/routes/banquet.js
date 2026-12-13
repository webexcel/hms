const express = require('express');
const router = express.Router();
const banquetController = require('../controllers/banquetController');
const { authenticate, authorize } = require('../middleware/auth');

router.use(authenticate);
router.use(authorize('admin', 'manager', 'front_desk'));

router.get('/config', banquetController.getConfig);
router.put('/config', authorize('admin'), banquetController.saveConfig);
router.get('/', banquetController.list);
router.post('/', banquetController.create);
router.get('/:id', banquetController.getById);
router.put('/:id', banquetController.update);
router.post('/:id/items', banquetController.addItem);
router.put('/:id/items/:itemId', banquetController.updateItem);
router.delete('/:id/items/:itemId', banquetController.removeItem);
router.put('/:id/agreed-total', banquetController.setAgreedTotal);
router.post('/:id/payments', banquetController.addPayment);
router.put('/:id/status', banquetController.setStatus);

module.exports = router;
