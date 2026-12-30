const jwt = require('jsonwebtoken');
const { jwtSecret } = require('../config/auth');
const { getTenantModels } = require('../config/connectionManager');
const clock = require('../utils/clock');

async function authenticate(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Access token required' });
    }

    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, jwtSecret);

    // Get tenant-scoped models from JWT tenant_db
    if (!decoded.tenant_db) {
      return res.status(401).json({ error: 'Invalid token: missing tenant' });
    }

    const models = getTenantModels(decoded.tenant_db);
    req.db = models;

    const [user, workingDate] = await Promise.all([
      models.User.findByPk(decoded.id, {
        attributes: ['id', 'username', 'email', 'full_name', 'role', 'is_active'],
      }),
      clock.readWorkingDate(models),
    ]);

    if (!user || !user.is_active) {
      return res.status(401).json({ error: 'User not found or inactive' });
    }

    req.user = user;
    // The rest of this request runs on the hotel's working date, when one is set
    clock.run(workingDate, next);
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Token expired' });
    }
    return res.status(401).json({ error: 'Invalid token' });
  }
}

const { authorize } = require('./rbac');

module.exports = { authenticate, authorize };
