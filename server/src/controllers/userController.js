const { Op } = require('sequelize');

const getAll = async (req, res, next) => {
  try {
    const { User } = req.db;
    const { search, role } = req.query;
    const where = {};

    if (search) {
      where[Op.or] = [
        { username: { [Op.like]: `%${search}%` } },
        { full_name: { [Op.like]: `%${search}%` } },
        { email: { [Op.like]: `%${search}%` } },
      ];
    }

    if (role) {
      where.role = role;
    }

    const users = await User.findAll({
      where,
      attributes: { exclude: ['password_hash'] },
      order: [['id', 'ASC']],
    });

    res.json(users);
  } catch (error) {
    next(error);
  }
};

const ROLES = ['admin', 'manager', 'front_desk', 'housekeeping', 'restaurant', 'staff'];

// Would this change leave the hotel without any active admin?
const isLastActiveAdmin = async (User, user) => {
  if (user.role !== 'admin' || !user.is_active) return false;
  const activeAdmins = await User.count({ where: { role: 'admin', is_active: true } });
  return activeAdmins <= 1;
};

// Sign the user out everywhere (used on deactivate / password reset)
const revokeSessions = async (req, userId) => {
  const { RefreshToken } = req.db;
  if (RefreshToken) await RefreshToken.destroy({ where: { user_id: userId } });
};

const create = async (req, res, next) => {
  try {
    const { User } = req.db;
    const { password, email, role, phone } = req.body;
    const username = (req.body.username || '').trim();
    const full_name = (req.body.full_name || '').trim();

    if (!username || !password || !full_name) {
      return res.status(400).json({ message: 'Username, password, and full name are required' });
    }
    if (role && !ROLES.includes(role)) {
      return res.status(400).json({ message: 'Invalid role' });
    }
    if (await User.findOne({ where: { username } })) {
      return res.status(400).json({ message: `Username "${username}" is already taken` });
    }

    const user = await User.create({
      username,
      password_hash: password,
      full_name,
      email: email || null,
      phone: phone || null,
      role: role || 'staff',
    });

    const { password_hash, ...safe } = user.toJSON();
    res.status(201).json(safe);
  } catch (error) {
    next(error);
  }
};

const update = async (req, res, next) => {
  try {
    const { User } = req.db;
    const user = await User.findByPk(req.params.id);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    const { email, role, password, phone } = req.body;
    const username = req.body.username !== undefined ? String(req.body.username).trim() : undefined;
    const full_name = req.body.full_name !== undefined ? String(req.body.full_name).trim() : undefined;
    const isSelf = user.id === req.user.id;
    const updates = {};

    if (username !== undefined && username !== user.username) {
      if (!username) return res.status(400).json({ message: 'Username cannot be empty' });
      if (await User.findOne({ where: { username } })) {
        return res.status(400).json({ message: `Username "${username}" is already taken` });
      }
      updates.username = username;
    }
    if (full_name !== undefined) {
      if (!full_name) return res.status(400).json({ message: 'Full name cannot be empty' });
      updates.full_name = full_name;
    }
    if (email !== undefined) updates.email = email || null;
    if (phone !== undefined) updates.phone = phone || null;
    if (role && role !== user.role) {
      if (!ROLES.includes(role)) return res.status(400).json({ message: 'Invalid role' });
      if (isSelf) return res.status(400).json({ message: 'You cannot change your own role' });
      if (await isLastActiveAdmin(User, user)) {
        return res.status(400).json({ message: 'Cannot change the role of the last active admin' });
      }
      updates.role = role;
    }
    if (password) {
      const bcrypt = require('bcryptjs');
      updates.password_hash = await bcrypt.hash(password, 10);
    }

    await user.update(updates);
    // Password reset by an admin: sign the user out of other sessions
    if (password && !isSelf) await revokeSessions(req, user.id);

    const { password_hash, ...safe } = user.toJSON();
    res.json(safe);
  } catch (error) {
    next(error);
  }
};

const toggleActive = async (req, res, next) => {
  try {
    const { User } = req.db;
    const user = await User.findByPk(req.params.id);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }
    if (user.id === req.user.id) {
      return res.status(400).json({ message: 'You cannot deactivate your own account' });
    }
    if (await isLastActiveAdmin(User, user)) {
      return res.status(400).json({ message: 'Cannot deactivate the last active admin' });
    }

    await user.update({ is_active: !user.is_active });
    if (!user.is_active) await revokeSessions(req, user.id);

    const { password_hash, ...safe } = user.toJSON();
    res.json(safe);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getAll,
  create,
  update,
  toggleActive,
};
