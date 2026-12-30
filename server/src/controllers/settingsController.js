const { Op } = require('sequelize');
const dayjs = require('dayjs');
const clock = require('../utils/clock');

const getAll = async (req, res, next) => {
  try {
    const { HotelSetting } = req.db;
    const settings = await HotelSetting.findAll({
      order: [['category', 'ASC'], ['key', 'ASC']],
    });

    const grouped = settings.reduce((acc, setting) => {
      const category = setting.category || 'general';
      if (!acc[category]) {
        acc[category] = [];
      }
      acc[category].push(setting);
      return acc;
    }, {});

    res.json(grouped);
  } catch (error) {
    next(error);
  }
};

const update = async (req, res, next) => {
  try {
    const { HotelSetting } = req.db;
    const { settings } = req.body;

    if (!Array.isArray(settings)) {
      return res.status(400).json({ message: 'settings must be an array of {key, value}' });
    }

    const updatePromises = settings.map(async ({ key, value, category }) => {
      const existing = await HotelSetting.findOne({ where: { key } });
      if (existing) {
        return existing.update({ value, category: category || existing.category });
      }
      return HotelSetting.create({ key, value, category: category || 'general' });
    });

    await Promise.all(updatePromises);

    const updatedSettings = await HotelSetting.findAll({
      order: [['category', 'ASC'], ['key', 'ASC']],
    });

    const grouped = updatedSettings.reduce((acc, setting) => {
      const category = setting.category || 'general';
      if (!acc[category]) {
        acc[category] = [];
      }
      acc[category].push(setting);
      return acc;
    }, {});

    res.json(grouped);
  } catch (error) {
    next(error);
  }
};

const MAX_DAYS_BACK = 60;

// Which shift reports (Format A) are already saved for a day
const savedShifts = async (db, date) => {
  const rows = await db.ShiftHandover.findAll({
    where: { shift_date: date, report_number: { [Op.regexp]: '^FA-[0-9]+$' } },
    attributes: ['shift', 'report_number'], raw: true,
  });
  return rows;
};
const lastShiftOf = (rows) => rows.find((r) => ['shift_2', 'night'].includes(r.shift));

// GET /working-date — the past day staff are entering, or null when working on today
const getWorkingDate = async (req, res, next) => {
  try {
    const date = await clock.readWorkingDate(req.db);
    const closed = date ? lastShiftOf(await savedShifts(req.db, date)) : null;
    res.json({ working_date: date, closed_report: closed?.report_number || null });
  } catch (error) {
    next(error);
  }
};

// PUT /working-date { date } — null or today: back to today's date
const setWorkingDate = async (req, res, next) => {
  try {
    const { HotelSetting, Reservation, Room, AuditLog } = req.db;
    const today = dayjs().format('YYYY-MM-DD');
    const wanted = req.body?.date || null;
    let date = null;
    if (wanted && wanted !== today) {
      date = clock.validPast(wanted);
      if (!date) return res.status(400).json({ message: 'Working date must be today or an earlier day' });
      if (dayjs(today).diff(dayjs(date), 'day') > MAX_DAYS_BACK) {
        return res.status(400).json({ message: `Working date can be at most ${MAX_DAYS_BACK} days back` });
      }
      // Money entered on a closed day would be in no shift report
      const closed = lastShiftOf(await savedShifts(req.db, date));
      if (closed) {
        return res.status(400).json({ message: `${dayjs(date).format('DD MMM')} is already closed (${closed.report_number}). Choose a later day.` });
      }
    }

    const old = await clock.readWorkingDate(req.db);
    const row = await HotelSetting.findOne({ where: { key: clock.KEY } });
    if (row) await row.update({ value: date });
    else await HotelSetting.create({ key: clock.KEY, value: date, category: 'system' });

    // Same as the midnight job: rooms expected that day show as reserved
    const arrivals = await Reservation.findAll({
      where: { check_in_date: date || today, status: { [Op.in]: ['pending', 'confirmed'] } },
      include: [{ model: Room, as: 'room' }],
    });
    for (const r of arrivals) {
      if (r.room?.status === 'available') await r.room.update({ status: 'reserved' });
    }

    if (AuditLog) {
      AuditLog.create({
        user_id: req.user?.id || null, action: 'working_date_changed', entity_type: 'HotelSetting',
        old_values: { working_date: old }, new_values: { working_date: date }, ip_address: req.ip,
      }).catch(() => {});
    }
    res.json({ working_date: date, closed_report: null });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getWorkingDate,
  setWorkingDate,
  getAll,
  update,
};
