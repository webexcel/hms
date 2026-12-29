const express = require('express');
const router = express.Router();
const settingsController = require('../controllers/settingsController');
const { authenticate, authorize } = require('../middleware/auth');

router.use(authenticate);

router.get('/', settingsController.getAll);
router.get('/working-date', settingsController.getWorkingDate);
router.put('/working-date', authorize('admin', 'manager'), settingsController.setWorkingDate);
router.put('/', authorize('admin'), settingsController.update);

module.exports = router;
