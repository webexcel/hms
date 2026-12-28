const { Op } = require('sequelize');
const { normalizePhone } = require('./messenger');

/**
 * Checked-in reservations of the guest who owns this number. The full number must match,
 * country code included, because this opens the guest's bill and lets them charge food to the room.
 */
async function currentStays(db, phone) {
  const { fn, col, where } = db.sequelize;
  const digits = [' ', '-', '(', ')'].reduce((e, ch) => fn('REPLACE', e, ch, ''), col('phone'));
  const candidates = await db.Guest.findAll({
    where: where(digits, { [Op.like]: `%${phone.slice(-10)}` }),
    attributes: ['id', 'phone'],
  });
  const guestIds = candidates.filter(g => normalizePhone(g.phone) === phone).map(g => g.id);
  if (!guestIds.length) return { guestIds, stays: [] };
  const stays = await db.Reservation.findAll({
    where: { guest_id: guestIds, status: 'checked_in' },
    include: [{ model: db.Room, as: 'room' }, { model: db.Billing, as: 'billing' }],
    order: [['id', 'ASC']],
  });
  return { guestIds, stays };
}

module.exports = { currentStays };
