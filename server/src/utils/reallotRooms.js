const { Op } = require('sequelize');
const dayjs = require('dayjs');
const { logAudit } = require('./auditLogger');

// When a guest is put into a room that is reserved for someone who has not arrived yet,
// the waiting booking is moved to another free room of the same type. Its dates, rate and
// advance stay as they were. Guests already in the hotel are never moved.

const D = 'YYYY-MM-DD';
const day = (d) => dayjs(d).format(D);
const later = (a, b) => (a > b ? a : b);
const nextDay = (d) => dayjs(d).add(1, 'day').format(D);
const isWaiting = (r) => ['pending', 'confirmed'].includes(r.status);

// Dates are YYYY-MM-DD; `end` is the day the room is free again. A short stay is stored with
// the same check-in and check-out date but still uses the room that day.
const overlaps = (start, end) => ({
  check_in_date: { [Op.lt]: end },
  [Op.or]: [
    { check_out_date: { [Op.gt]: start } },
    { booking_type: 'hourly', check_in_date: { [Op.gte]: start } },
  ],
});

const guestName = (r) => [r.guest?.first_name, r.guest?.last_name].filter(Boolean).join(' ') || 'another guest';
const typeLabel = (t) => String(t || '').replace(/_/g, ' ');

const refuse = (message) => Object.assign(new Error(message), { status: 400, staffMessage: message });

const findFreeRoom = async (db, booking, avoidRoomIds, transaction) => {
  const { Room, Reservation } = db;
  const today = day();
  const start = later(day(booking.check_in_date), today);
  const end = booking.booking_type === 'hourly' ? nextDay(start) : later(day(booking.check_out_date), nextDay(start));
  const arrivesToday = start === today;

  const busy = await Reservation.findAll({
    where: { status: { [Op.in]: ['pending', 'confirmed', 'checked_in'] }, id: { [Op.ne]: booking.id }, ...overlaps(start, end) },
    attributes: ['room_id'], raw: true, transaction,
  });
  const skip = new Set([...avoidRoomIds, booking.room_id, ...busy.map(b => b.room_id)]);
  const beds = Math.min(booking.adults || 1, booking.room.max_occupancy || Infinity);

  const rank = (r) => {
    if (!arrivesToday) return r.status === 'occupied' ? 1 : 0;
    if (r.status === 'available') return ['clean', 'inspected'].includes(r.cleanliness_status) ? 0 : 1;
    return r.status === 'cleaning' ? 2 : 3;
  };
  const rooms = await Room.findAll({ where: { room_type: booking.room.room_type }, transaction });
  return rooms
    .filter(r => !skip.has(r.id)
      && r.status !== 'maintenance' && r.cleanliness_status !== 'out_of_order'
      && !(arrivesToday && r.status === 'occupied')
      && (!r.max_occupancy || r.max_occupancy >= beds))
    .sort((a, b) => rank(a) - rank(b)
      || (a.floor !== booking.room.floor) - (b.floor !== booking.room.floor)
      || String(a.room_number).localeCompare(String(b.room_number), undefined, { numeric: true }))[0] || null;
};

/**
 * Move waiting bookings out of the rooms a guest is taking. Run it in the same transaction
 * that gives the guest the room.
 *
 * @param {number[]} roomIds - rooms being taken
 * @param {string|Date} checkIn, checkOut - the stay; same date for a short stay
 * @param {number} [excludeId] - the staying guest's own reservation
 * @param {boolean} [strict=true] - refuse when a booking has nowhere to go; otherwise leave it and report it
 * @returns {{moves: Array, stuck: Array}}
 */
const makeWay = async (db, { roomIds, checkIn, checkOut, excludeId = null, strict = true, userId = null, ip = null, transaction }) => {
  const { Reservation, Room, Guest } = db;
  const start = day(checkIn);
  const end = later(day(checkOut), nextDay(start));
  const today = day();

  // One re-allotment at a time, so two walk-ins can't send two bookings to the same free room
  await Room.findAll({ attributes: ['id'], order: [['id', 'ASC']], lock: transaction.LOCK.UPDATE, raw: true, transaction });

  const clashes = (await Reservation.findAll({
    where: {
      room_id: { [Op.in]: roomIds },
      status: { [Op.in]: ['pending', 'confirmed', 'checked_in'] },
      ...(excludeId ? { id: { [Op.ne]: excludeId } } : {}),
      ...overlaps(start, end),
    },
    include: [{ model: Room, as: 'room' }, { model: Guest, as: 'guest' }],
    order: [['check_in_date', 'ASC'], ['id', 'ASC']],
    transaction,
  })).filter(r => !isWaiting(r)
    // Bookings whose dates are over and never arrived don't hold the room
    || day(r.check_out_date) > today || (r.booking_type === 'hourly' && day(r.check_in_date) >= today));

  const inHouse = clashes.find(r => !isWaiting(r));
  if (inHouse) throw refuse(`Room ${inHouse.room.room_number} is occupied by ${guestName(inHouse)} (${inHouse.reservation_number}).`);

  const moves = [];
  const stuck = [];
  for (const booking of clashes) {
    const from = booking.room;
    const to = await findFreeRoom(db, booking, roomIds, transaction);
    if (!to) {
      if (strict) {
        throw refuse(`Room ${from.room_number} is reserved for ${guestName(booking)} (${booking.reservation_number}, `
          + `${dayjs(booking.check_in_date).format('DD MMM')} to ${dayjs(booking.check_out_date).format('DD MMM')}) `
          + `and no other ${typeLabel(from.room_type)} room is free for those dates. Move that booking to another room type first.`);
      }
      stuck.push({ reservation_number: booking.reservation_number, guest_name: guestName(booking), room_number: from.room_number });
      continue;
    }
    await booking.update({ room_id: to.id }, { transaction });
    if (day(booking.check_in_date) <= today && to.status === 'available') {
      await to.update({ status: 'reserved' }, { transaction });
    }
    moves.push({
      reservation_id: booking.id,
      reservation_number: booking.reservation_number,
      guest_name: guestName(booking),
      from_room_id: from.id, from_room: from.room_number,
      to_room_id: to.id, to_room: to.room_number,
      user_id: userId, ip_address: ip,
    });
  }
  return { moves, stuck };
};

// After the transaction commits: write the audit trail and update channel availability
const afterMoves = (db, moves, inventorySync) => Promise.all(moves.map(async (m) => {
  await logAudit(db.AuditLog, {
    action: 'room_reallotted',
    entity_type: 'Reservation',
    entity_id: m.reservation_id,
    user_id: m.user_id,
    ip_address: m.ip_address,
    old_values: { room_id: m.from_room_id, room_number: m.from_room },
    new_values: { room_id: m.to_room_id, room_number: m.to_room, reason: 'Room given to another guest' },
  });
  inventorySync.handleInventoryChange(db, m.reservation_id).catch(() => {});
}));

// One line for staff, or '' when nothing moved
const describe = ({ moves = [], stuck = [] } = {}) => [
  ...moves.map(m => `${m.guest_name}'s booking (${m.reservation_number}) moved from Room ${m.from_room} to Room ${m.to_room}.`),
  ...stuck.map(s => `Room ${s.room_number} is still reserved for ${s.guest_name} (${s.reservation_number}): no other room of this type is free.`),
].join(' ');

module.exports = { makeWay, afterMoves, describe };
