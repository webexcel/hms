const { Op } = require('sequelize');
const dayjs = require('dayjs');
const logger = require('../utils/logger');
const clock = require('../utils/clock');
const { getPagination, getPagingData } = require('../utils/pagination');
const waNotifier = require('../services/whatsapp/hotelNotifier');
const { faKey, isRealFaClose, faPeriodStartAfter, today: todayYmd, yesterday: yesterdayYmd, ymd } = require('../utils/shiftClose');

const list = async (req, res, next) => {
  try {
    const { ShiftHandover, User } = req.db;
    const { page = 1, limit = 10 } = req.query;
    const { offset, limit: size } = getPagination(page, limit);

    const data = await ShiftHandover.findAndCountAll({
      include: [
        {
          model: User,
          as: 'outgoingUser',
          attributes: ['id', 'username', 'full_name', 'role'],
        },
        {
          model: User,
          as: 'incomingUser',
          attributes: ['id', 'username', 'full_name', 'role'],
        },
      ],
      limit: size,
      offset,
      order: [['created_at', 'DESC']],
    });

    const response = getPagingData(data, page, size);
    res.json(response);
  } catch (error) {
    next(error);
  }
};

// Days left without any Format A report before `reportDate`: everything between the last saved
// report's date and reportDate. Empty when there is no earlier report at all (first report ever).
const findSkippedDates = async (ShiftHandover, reportDate) => {
  const last = await ShiftHandover.max('shift_date', {
    where: { report_number: { [Op.regexp]: '^FA-[0-9]+$' }, shift_date: { [Op.lt]: reportDate } },
  });
  if (!last) return { last_saved_date: null, skipped_dates: [] };
  const skipped = [];
  for (let d = dayjs(ymd(last)).add(1, 'day'); d.isBefore(dayjs(reportDate), 'day') && skipped.length < 60; d = d.add(1, 'day')) {
    skipped.push(d.format('YYYY-MM-DD'));
  }
  return { last_saved_date: ymd(last), skipped_dates: skipped };
};
const SKIP_OVERRIDE_ROLES = ['admin', 'manager'];
const fmtDay = (d) => dayjs(d).format('DD MMM');

const create = async (req, res, next) => {
  try {
    const { sequelize, ShiftHandover, User, Room, Reservation, Billing, Payment } = req.db;

    // Check if a report already exists for this date+shift
    const { shift_date, shift } = req.body;
    if (shift_date && shift) {
      const existing = await ShiftHandover.findOne({
        where: {
          shift_date,
          shift,
          report_number: { [Op.regexp]: '^FA-[0-9]+$' },
        },
      });
      if (existing) {
        return res.status(400).json({ message: `${existing.report_number} already exists for ${shift_date} (${shift}). Cannot create duplicate.` });
      }
    }

    // A day with no shift report in between? Its money would land in this report.
    // Admin / manager may save anyway with a reason; everyone else saves the missed day first.
    let skipNote = '';
    if (shift_date) {
      const { skipped_dates: skipped } = await findSkippedDates(ShiftHandover, ymd(shift_date));
      if (skipped.length) {
        const list = skipped.map(fmtDay).join(', ');
        const reason = String(req.body.skip_reason || '').trim();
        if (!SKIP_OVERRIDE_ROLES.includes(req.user?.role)) {
          return res.status(409).json({
            code: 'DATE_SKIPPED', skipped_dates: skipped, can_override: false,
            message: `No shift report saved for ${list}. Save ${fmtDay(skipped[0])} first (change the report date), or ask a manager.`,
          });
        }
        if (reason.length < 5) {
          return res.status(409).json({
            code: 'DATE_SKIPPED', skipped_dates: skipped, can_override: true,
            message: `No shift report saved for ${list}. Save that day first, or give a reason to save ${fmtDay(shift_date)} anyway.`,
          });
        }
        skipNote = ` | Skipped ${list}: ${reason.slice(0, 200)}`;
        logger.warn(`Format A saved for ${ymd(shift_date)} with no report for ${list} by user ${req.user?.id}: ${reason}`);
      }
    }
    delete req.body.skip_reason;
    if (skipNote) req.body.notes = `${req.body.notes || ''}${skipNote}`.slice(0, 2000);

    // Generate next FA sequence number — only count FA-NNNN format
    const lastReport = await ShiftHandover.findOne({
      where: { report_number: { [Op.regexp]: '^FA-[0-9]+$' } },
      order: [['report_number', 'DESC']],
      attributes: ['report_number'],
      raw: true,
    });
    let nextNum = 1;
    if (lastReport?.report_number) {
      const match = lastReport.report_number.match(/^FA-(\d+)$/);
      if (match) nextNum = parseInt(match[1]) + 1;
    }
    const reportNumber = `FA-${String(nextNum).padStart(4, '0')}`;

    const handover = await ShiftHandover.create({
      ...req.body,
      report_number: reportNumber,
      outgoing_user_id: req.user.id,
      status: 'pending',
    });

    // Tag transactions from this shift period — skip for backfilled past-date handovers
    // (their `created_at` is "now" but the handover represents an old day; tagging current
    // payments would corrupt the current shift's reconciliation)
    // A night shift closed after midnight under yesterday's date still closes the running shift
    // (late close), unless a later shift was already saved — then it's a backfill.
    let isBackfill = false;
    if (handover.shift_date) {
      const sd = ymd(handover.shift_date);
      if (sd < yesterdayYmd()) isBackfill = true;
      // Catching up on a past working date: every past day is entered and closed on its own
      else if (sd < todayYmd() && clock.workingDate()) isBackfill = true;
      else if (sd < todayYmd()) {
        const others = await ShiftHandover.findAll({
          where: { report_number: { [Op.regexp]: '^FA-[0-9]+$' }, id: { [Op.ne]: handover.id } },
          attributes: ['id', 'shift', 'shift_date', 'created_at'], raw: true,
        });
        isBackfill = others.some((g) => faKey(g) > faKey(handover));
      }
    }
    if (isBackfill) {
      // Close only that date's entries and money (what its report shows), so the current shift
      // doesn't count them again
      try {
        const { HrHandover, OtherReceipt, ExpenseEntry, RestaurantOrder } = req.db;
        const day = ymd(handover.shift_date);
        const prev = await ShiftHandover.findOne({
          where: { id: { [Op.ne]: handover.id } }, order: [['created_at', 'DESC']], raw: true,
        });
        const tag = { shift_handover_id: handover.id };
        const start = backfillStart(prev, day);
        const inDay = { [Op.between]: [start, dayjs(day).endOf('day').toDate()] };
        const where = { shift_date: day, shift_handover_id: null, created_at: { [Op.gte]: start } };
        await Payment.update(tag, { where: { shift_handover_id: null, payment_date: inDay } });
        await RestaurantOrder.update(tag, {
          where: { room_id: null, payment_status: 'paid', status: { [Op.ne]: 'cancelled' }, shift_handover_id: null, created_at: inDay },
        });
        if (HrHandover) await HrHandover.update(tag, { where });
        if (ExpenseEntry) await ExpenseEntry.update(tag, { where: { paid_by: 'front_office', expense_date: day, shift_handover_id: null } });
        if (OtherReceipt) await OtherReceipt.update(tag, { where });
      } catch (e) {
        logger.error(`Format A ${reportNumber}: could not mark past-date entries as closed: ${e.message}`);
      }
    }
    try {
      if (isBackfill) throw new Error('skip-tagging-backfill');
      const { RestaurantOrder, HrHandover, GpayTransfer, Payment } = req.db;

      // Find the previous handover to determine this shift's period
      const prevHandover = await findLastRealClose(ShiftHandover, handover.id);
      const periodStart = prevHandover ? faPeriodStartAfter(prevHandover) : new Date(0);
      const periodEnd = new Date(handover.created_at || handover.createdAt);
      const periodWhere = { shift_handover_id: null, created_at: { [Op.between]: [periodStart, periodEnd] } };

      // 1. Tag walk-in restaurant orders (use paid_at, not created_at)
      await RestaurantOrder.update(
        { shift_handover_id: handover.id },
        {
          where: {
            room_id: null,
            payment_status: 'paid',
            shift_handover_id: null,
            paid_at: { [Op.between]: [periodStart, periodEnd] },
          },
        }
      ).catch(() => {});

      // 2. Tag HR handovers and other money received (OTA cash etc.)
      if (HrHandover) await HrHandover.update({ shift_handover_id: handover.id }, { where: periodWhere }).catch(() => {});
      const { OtherReceipt } = req.db;
      if (OtherReceipt) await OtherReceipt.update({ shift_handover_id: handover.id }, { where: periodWhere }).catch(() => {});

      // 3. Tag GPay transfers
      if (GpayTransfer) await GpayTransfer.update({ shift_handover_id: handover.id }, { where: periodWhere }).catch(() => {});

      // 4. Tag room billing payments (advances, checkout payments, refunds)
      if (Payment) await Payment.update({ shift_handover_id: handover.id }, { where: periodWhere }).catch(() => {});

      // 5. Tag expenses paid from Front Office cash
      const { ExpenseEntry } = req.db;
      if (ExpenseEntry) await ExpenseEntry.update({ shift_handover_id: handover.id }, { where: { ...periodWhere, paid_by: 'front_office' } }).catch(() => {});
    } catch (e) { /* non-critical */ }

    const created = await ShiftHandover.findByPk(handover.id, {
      include: [
        {
          model: User,
          as: 'outgoingUser',
          attributes: ['id', 'username', 'full_name', 'role', 'phone'],
        },
        {
          model: User,
          as: 'incomingUser',
          attributes: ['id', 'username', 'full_name', 'role', 'phone'],
        },
      ],
    });

    // Gather real-time hotel stats for WhatsApp report
    const today = dayjs().format('YYYY-MM-DD');

    const [roomStats, pendingCheckins, pendingCheckouts, outstandingData] = await Promise.all([
      // Room occupancy
      Room.findAll({
        attributes: [
          'status',
          [sequelize.fn('COUNT', sequelize.col('id')), 'count'],
        ],
        group: ['status'],
        raw: true,
      }),
      // Today's pending check-ins
      Reservation.count({
        where: {
          check_in_date: today,
          status: { [Op.in]: ['pending', 'confirmed'] },
        },
      }),
      // Today's pending check-outs
      Reservation.count({
        where: {
          check_out_date: today,
          status: 'checked_in',
        },
      }),
      // Outstanding bills
      Billing.findAll({
        where: { payment_status: { [Op.in]: ['unpaid', 'partial'] } },
        attributes: [
          [sequelize.fn('COUNT', sequelize.col('id')), 'count'],
          [sequelize.fn('SUM', sequelize.col('balance_due')), 'totalDue'],
        ],
        raw: true,
      }),
    ]);

    const totalRooms = roomStats.reduce((sum, r) => sum + parseInt(r.count), 0);
    const occupiedRooms = parseInt((roomStats.find(r => r.status === 'occupied') || {}).count || 0);
    const outstandingBills = parseInt(outstandingData[0]?.count || 0);
    const outstandingAmount = parseFloat(outstandingData[0]?.totalDue || 0).toFixed(2);

    // Parse tasks_pending JSON
    let tasksPending = created.tasks_pending || [];
    if (typeof tasksPending === 'string') {
      try { tasksPending = JSON.parse(tasksPending); } catch (e) { tasksPending = []; }
    }

    // Get management phone numbers (admin + manager users)
    const managers = await User.findAll({
      where: { role: { [Op.in]: ['admin', 'manager'] }, is_active: true },
      attributes: ['phone'],
      raw: true,
    });
    const managementPhones = managers.map(m => m.phone).filter(Boolean);

    const outgoingName = created.outgoingUser
      ? (created.outgoingUser.full_name || created.outgoingUser.username)
      : 'Unknown';
    const incomingName = created.incomingUser
      ? (created.incomingUser.full_name || created.incomingUser.username)
      : null;

    // Send WhatsApp shift handover report to management (fire-and-forget)
    waNotifier.notifyShiftHandover({
      db: req.db,
      managementPhones,
      outgoingStaffName: outgoingName,
      incomingStaffName: incomingName,
      shiftDate: dayjs(created.shift_date).format('DD MMM YYYY'),
      shift: created.shift,
      cashInHand: created.cash_in_hand,
      totalCollections: created.total_collections,
      pendingCheckouts,
      pendingCheckins,
      occupiedRooms,
      totalRooms,
      outstandingBills,
      outstandingAmount,
      tasksPending,
      notes: created.notes,
    }).catch(() => {});

    res.status(201).json(created);
  } catch (error) {
    next(error);
  }
};

const getPending = async (req, res, next) => {
  try {
    const { ShiftHandover, User } = req.db;
    const handovers = await ShiftHandover.findAll({
      where: {
        incoming_user_id: req.user.id,
        status: 'pending',
      },
      include: [
        {
          model: User,
          as: 'outgoingUser',
          attributes: ['id', 'username', 'full_name', 'role'],
        },
        {
          model: User,
          as: 'incomingUser',
          attributes: ['id', 'username', 'full_name', 'role'],
        },
      ],
      order: [['created_at', 'DESC']],
    });

    res.json(handovers);
  } catch (error) {
    next(error);
  }
};

const accept = async (req, res, next) => {
  try {
    const { ShiftHandover, User } = req.db;
    const { id } = req.params;

    const handover = await ShiftHandover.findByPk(id);

    if (!handover) {
      return res.status(404).json({ message: 'Shift handover not found' });
    }

    if (handover.status !== 'pending') {
      return res.status(400).json({ message: 'Shift handover is not pending' });
    }

    await handover.update({
      status: 'accepted',
      incoming_user_id: req.user.id,
    });

    const updated = await ShiftHandover.findByPk(id, {
      include: [
        {
          model: User,
          as: 'outgoingUser',
          attributes: ['id', 'username', 'full_name', 'role'],
        },
        {
          model: User,
          as: 'incomingUser',
          attributes: ['id', 'username', 'full_name', 'role'],
        },
      ],
    });

    res.json(updated);
  } catch (error) {
    next(error);
  }
};

const reject = async (req, res, next) => {
  try {
    const { ShiftHandover, User } = req.db;
    const { id } = req.params;

    const handover = await ShiftHandover.findByPk(id);

    if (!handover) {
      return res.status(404).json({ message: 'Shift handover not found' });
    }

    if (handover.status !== 'pending') {
      return res.status(400).json({ message: 'Shift handover is not pending' });
    }

    await handover.update({ status: 'rejected' });

    const updated = await ShiftHandover.findByPk(id, {
      include: [
        {
          model: User,
          as: 'outgoingUser',
          attributes: ['id', 'username', 'full_name', 'role'],
        },
        {
          model: User,
          as: 'incomingUser',
          attributes: ['id', 'username', 'full_name', 'role'],
        },
      ],
    });

    res.json(updated);
  } catch (error) {
    next(error);
  }
};

const getById = async (req, res, next) => {
  try {
    const { ShiftHandover, User } = req.db;
    const handover = await ShiftHandover.findByPk(req.params.id, {
      include: [
        {
          model: User,
          as: 'outgoingUser',
          attributes: ['id', 'username', 'full_name', 'role'],
        },
        {
          model: User,
          as: 'incomingUser',
          attributes: ['id', 'username', 'full_name', 'role'],
        },
      ],
    });

    if (!handover) {
      return res.status(404).json({ message: 'Shift handover not found' });
    }

    res.json(handover);
  } catch (error) {
    next(error);
  }
};

const getStats = async (req, res, next) => {
  try {
    const { ShiftHandover } = req.db;
    const total = await ShiftHandover.count();
    const pending = await ShiftHandover.count({ where: { status: 'pending' } });
    const accepted = await ShiftHandover.count({ where: { status: 'accepted' } });
    const rejected = await ShiftHandover.count({ where: { status: 'rejected' } });

    res.json({ total, pending, accepted, rejected });
  } catch (error) {
    next(error);
  }
};

// POST /hr-handover — Record money given to HR
const createHrHandover = async (req, res, next) => {
  try {
    const { HrHandover } = req.db;
    const { amount, given_to, notes, shift_date, shift } = req.body;
    if (!amount || parseFloat(amount) <= 0) return res.status(400).json({ message: 'Amount must be greater than 0' });
    if (!given_to) return res.status(400).json({ message: 'HR person name is required' });

    const record = await HrHandover.create({
      amount: parseFloat(amount),
      given_to,
      notes: notes || null,
      shift_date: shift_date || clock.today(),
      shift: shift || null,
      created_by: req.user?.id || null,
    });
    res.status(201).json(record);
  } catch (error) {
    next(error);
  }
};

// POST /other-receipt — Money received that is not a guest bill (cash from an OTA, misc income)
const RECEIPT_METHODS = ['cash', 'upi', 'card', 'bank_transfer'];
const createOtherReceipt = async (req, res, next) => {
  try {
    const { OtherReceipt } = req.db;
    const { amount, source, received_from, notes, payment_method, shift_date, shift } = req.body;
    const amt = Math.round((parseFloat(amount) || 0) * 100) / 100;
    if (!(amt > 0)) return res.status(400).json({ message: 'Amount must be greater than 0' });
    const src = String(source || '').trim();
    if (!src) return res.status(400).json({ message: 'Select where the money came from' });
    if (src === 'Other' && !String(notes || received_from || '').trim()) {
      return res.status(400).json({ message: 'Write what the money is for' });
    }
    const method = RECEIPT_METHODS.includes(payment_method) ? payment_method : 'cash';
    const record = await OtherReceipt.create({
      amount: amt,
      source: src.slice(0, 50),
      received_from: String(received_from || '').trim().slice(0, 100) || null,
      notes: String(notes || '').trim().slice(0, 255) || null,
      payment_method: method,
      shift_date: shift_date || clock.today(),
      shift: shift || null,
      created_by: req.user?.id || null,
    });
    const { AuditLog } = req.db;
    if (AuditLog) {
      AuditLog.create({
        user_id: req.user?.id || null, action: 'other_receipt_added', entity_type: 'OtherReceipt', entity_id: record.id,
        new_values: record.toJSON(), ip_address: req.ip,
      }).catch(() => {});
    }
    res.status(201).json(record);
  } catch (error) {
    next(error);
  }
};

// DELETE /other-receipt/:id — only while its shift is still open
const deleteOtherReceipt = async (req, res, next) => {
  try {
    const { OtherReceipt, AuditLog } = req.db;
    const record = await OtherReceipt.findByPk(req.params.id);
    if (!record) return res.status(404).json({ message: 'Record not found' });
    if (Array.isArray(record.ota_payment_ids) && record.ota_payment_ids.length) {
      return res.status(400).json({ message: 'This is an OTA payout. Undo it on the OTA Bookings & Payouts page so the booking shows as owed again.' });
    }
    if (record.shift_handover_id && !['admin', 'manager'].includes(req.user?.role)) {
      return res.status(403).json({ message: 'This shift is already closed. Ask a manager to remove it.' });
    }
    const old = record.toJSON();
    await record.destroy();
    if (AuditLog) {
      AuditLog.create({
        user_id: req.user?.id || null, action: 'other_receipt_removed', entity_type: 'OtherReceipt', entity_id: old.id,
        old_values: old, ip_address: req.ip,
      }).catch(() => {});
    }
    res.json({ message: 'Removed' });
  } catch (error) {
    next(error);
  }
};

// GET /hr-handover?date= — List HR handovers for a date
const listHrHandovers = async (req, res, next) => {
  try {
    const { HrHandover } = req.db;
    const { date } = req.query;
    const reportDate = date || clock.today();
    const records = await HrHandover.findAll({
      where: { shift_date: reportDate },
      order: [['created_at', 'ASC']],
      raw: true,
    });
    const total = records.reduce((s, r) => s + (parseFloat(r.amount) || 0), 0);
    res.json({ records, total: Math.round(total * 100) / 100 });
  } catch (error) {
    next(error);
  }
};

// DELETE /hr-handover/:id
const deleteHrHandover = async (req, res, next) => {
  try {
    const { HrHandover } = req.db;
    const record = await HrHandover.findByPk(req.params.id);
    if (!record) return res.status(404).json({ message: 'Record not found' });
    // Once its shift is closed the cash is counted in that report — only a manager may take it out
    if (record.shift_handover_id && !['admin', 'manager'].includes(req.user?.role)) {
      return res.status(403).json({ message: 'This shift is already closed. Ask a manager to remove it.' });
    }
    const old = record.toJSON();
    await record.destroy();
    if (req.db.AuditLog) {
      req.db.AuditLog.create({
        user_id: req.user?.id || null, action: 'hr_handover_removed', entity_type: 'HrHandover', entity_id: old.id,
        old_values: old, ip_address: req.ip,
      }).catch(() => {});
    }
    res.json({ message: 'HR handover record deleted' });
  } catch (error) {
    next(error);
  }
};

// GET /format-a/last-closing — Get the closing balance from the most recent saved handover
const getLastClosing = async (req, res, next) => {
  try {
    const { ShiftHandover } = req.db;
    const last = await ShiftHandover.findOne({
      where: { status: { [Op.in]: ['pending', 'accepted'] } },
      order: [['created_at', 'DESC']],
    });
    const closingBalance = last ? parseFloat(last.cash_in_hand) || 0 : 0;
    res.json({ closing_balance: closingBalance });
  } catch (error) {
    next(error);
  }
};

// GET /format-a — Auto-populated Format A shift handover report
// A "real" shift close is one saved for its own day. Backfilled reports (saved later for a
// past date) don't mark the end of the current shift, so they are skipped.
const findLastRealClose = async (ShiftHandover, beforeId = null) => {
  const recent = await ShiftHandover.findAll({
    where: {
      report_number: { [Op.regexp]: '^FA-[0-9]+$' },
      ...(beforeId ? { id: { [Op.lt]: beforeId } } : {}),
    },
    order: [['created_at', 'DESC']],
    limit: 50,
    raw: true,
  });
  return recent.find((h) => isRealFaClose(h, recent)) || null;
};

// Where a past-date report starts: that day's midnight, or the last saved close if it closed a shift
// of that same day. (A report saved that day for an EARLIER date says nothing about this day, and
// entries typed in on a working date carry the time they were typed, so those start at midnight.)
const backfillStart = (lastHandover, reportDate) => {
  const t = lastHandover?.created_at || lastHandover?.createdAt;
  const closedThatDay = t && ymd(t) === reportDate && ymd(lastHandover.shift_date) === reportDate;
  return closedThatDay && !clock.workingDate() ? new Date(t) : dayjs(reportDate).startOf('day').toDate();
};

const getFormatA = async (req, res, next) => {
  try {
    const { Room, Guest, Reservation, Payment, Billing, RestaurantOrder, ShiftHandover } = req.db;
    const { date } = req.query;
    const reportDate = date || clock.today();
    let dayEnd = dayjs(reportDate).endOf('day').toDate();

    // Find last saved shift — use its timestamp as the start for this shift's data
    const lastHandover = await ShiftHandover.findOne({
      order: [['created_at', 'DESC']],
      raw: true,
    });
    const previousClosingBalance = lastHandover ? parseFloat(lastHandover.cash_in_hand) || 0 : 0;
    // Data start:
    //  • Current shift (today / future date): everything since the last real shift close — even if
    //    that close was yesterday — so late-night money received after closing isn't lost.
    //  • Backfill (past date): that calendar day (or from a close made on that day).
    const todayStart = dayjs(reportDate).startOf('day').toDate();
    // Yesterday is still the running shift while its Shift 2 isn't closed and nothing later has
    // been closed: the night shift being closed after midnight
    let isCurrentShift = !dayjs(reportDate).isBefore(dayjs(), 'day');
    if (!isCurrentShift && reportDate === yesterdayYmd() && !clock.workingDate()) {
      const later = await ShiftHandover.count({
        where: {
          report_number: { [Op.regexp]: '^FA-[0-9]+$' },
          [Op.or]: [{ shift_date: { [Op.gt]: reportDate } }, { shift_date: reportDate, shift: { [Op.in]: ['shift_2', 'night'] } }],
        },
      });
      isCurrentShift = later === 0;
    }
    if (isCurrentShift) dayEnd = dayjs().endOf('day').toDate();
    let dayStart = todayStart;
    // Money already counted in a past-date report saved since the last real close is left out
    let notInBackfill = {};
    if (isCurrentShift) {
      const lastClose = await findLastRealClose(ShiftHandover);
      const lastCloseTime = lastClose && (lastClose.created_at || lastClose.createdAt);
      if (lastCloseTime) {
        dayStart = faPeriodStartAfter(lastClose);
        const backfills = await ShiftHandover.findAll({
          where: { report_number: { [Op.regexp]: '^FA-[0-9]+$' }, id: { [Op.gte]: lastClose.id } },
          attributes: ['id'], raw: true,
        });
        if (backfills.length) {
          notInBackfill = { [Op.and]: [{ [Op.or]: [
            { shift_handover_id: null },
            { shift_handover_id: { [Op.notIn]: backfills.map((b) => b.id) } },
          ] }] };
        }
      }
    } else {
      dayStart = backfillStart(lastHandover, reportDate);
    }
    // Past date with a shift still to save: only money no saved report has counted yet, so the day's
    // second shift doesn't repeat the first. Once both shifts are saved the whole day is shown.
    let openOnly = {};
    if (!isCurrentShift) {
      const saved = (await ShiftHandover.findAll({
        where: { shift_date: reportDate, report_number: { [Op.regexp]: '^FA-[0-9]+$' } },
        attributes: ['shift'], raw: true,
      })).map((h) => h.shift);
      const bothSaved = saved.some((x) => ['shift_1', 'morning'].includes(x)) && saved.some((x) => ['shift_2', 'night'].includes(x));
      if (!bothSaved) openOnly = { shift_handover_id: null };
    }
    // Payments: by payment_date in the window. For the current shift also include payments
    // ENTERED since the last close but dated earlier (e.g. backdated check-in advances).
    const paymentWindow = isCurrentShift
      ? { [Op.or]: [
          { payment_date: { [Op.between]: [dayStart, dayEnd] } },
          { created_at: { [Op.between]: [dayStart, dayEnd] } },
        ], ...notInBackfill }
      : { payment_date: { [Op.between]: [dayStart, dayEnd] }, ...openOnly };

    // 1. Room-wise status with guest details
    const rooms = await Room.findAll({
      order: [['room_number', 'ASC']],
      raw: true,
    });

    // Get active reservations for today (checked_in or reserved for today)
    const { BillingItem } = req.db;
    const activeReservations = await Reservation.findAll({
      where: {
        status: { [Op.in]: ['checked_in', 'confirmed', 'pending', 'checked_out'] },
        check_in_date: { [Op.lte]: reportDate },
        check_out_date: { [Op.gte]: reportDate },
      },
      include: [
        { model: Guest, as: 'guest', attributes: ['id', 'first_name', 'last_name', 'phone'] },
        { model: Billing, as: 'billing', attributes: ['id', 'paid_amount', 'balance_due', 'grand_total', 'notes'], include: [
          { model: BillingItem, as: 'items', attributes: ['item_type', 'description', 'amount'] },
        ]},
      ],
    });

    // Map reservations by room_id
    const resByRoom = {};
    for (const r of activeReservations) {
      resByRoom[r.room_id] = r;
    }

    const roomList = rooms.map(room => {
      const res = resByRoom[room.id];
      const items = res?.billing?.items || [];
      const restaurantBill = items
        .filter(i => i.item_type === 'restaurant')
        .reduce((s, i) => s + (parseFloat(i.amount) || 0), 0);
      const extraBedTotal = items
        .filter(i => i.item_type === 'service' && i.description && i.description.toLowerCase().includes('extra bed'))
        .reduce((s, i) => s + (parseFloat(i.amount) || 0), 0);
      return {
        room_number: room.room_number,
        floor: room.floor,
        room_type: room.room_type,
        status: room.status,
        guest_name: res?.guest ? `${res.guest.first_name} ${res.guest.last_name}`.trim() : null,
        guest_phone: res?.guest?.phone || null,
        check_in: res?.check_in_date || null,
        check_out: res?.check_out_date || null,
        actual_check_in: res?.actual_check_in || null,
        actual_check_out: res?.actual_check_out || null,
        rate_per_night: res ? parseFloat(res.rate_per_night) || 0 : null,
        advance_paid: res ? parseFloat(res.advance_paid) || 0 : null,
        paid_amount: res?.billing ? parseFloat(res.billing.paid_amount) || 0 : 0,
        balance_due: res?.billing ? parseFloat(res.billing.balance_due) || 0 : 0,
        restaurant_bill: Math.round(restaurantBill * 100) / 100,
        extra_bed: Math.round(extraBedTotal * 100) / 100,
        notes: res?.billing?.notes || null,
        source: res?.source || null,
        reservation_status: res?.status || null,
        reservation_number: res?.reservation_number || null,
      };
    });

    // Room summary counts
    const roomSummary = {
      total: rooms.length,
      occupied: rooms.filter(r => r.status === 'occupied').length,
      available: rooms.filter(r => r.status === 'available').length,
      reserved: rooms.filter(r => r.status === 'reserved').length,
      maintenance: rooms.filter(r => r.status === 'maintenance').length,
      cleaning: rooms.filter(r => r.status === 'cleaning').length,
    };

    // 2. Today's check-ins
    const checkIns = await Reservation.findAll({
      where: {
        actual_check_in: { [Op.between]: [dayStart, dayEnd] },
      },
      include: [
        { model: Guest, as: 'guest', attributes: ['first_name', 'last_name', 'phone'] },
        { model: Room, as: 'room', attributes: ['room_number', 'room_type'] },
      ],
      order: [['actual_check_in', 'ASC']],
    });

    // 3. Today's check-outs
    const checkOuts = await Reservation.findAll({
      where: {
        actual_check_out: { [Op.between]: [dayStart, dayEnd] },
      },
      include: [
        { model: Guest, as: 'guest', attributes: ['first_name', 'last_name', 'phone'] },
        { model: Room, as: 'room', attributes: ['room_number', 'room_type'] },
      ],
      order: [['actual_check_out', 'ASC']],
    });

    // 4. All payments received today (detailed breakup) — filtered by payment_date
    // so backdated check-in advances flow into the correct day's report
    const payments = await Payment.findAll({
      where: {
        ...paymentWindow,
        payment_method: { [Op.ne]: 'ota_collected' }, // OTA commission / payouts never pass through the front desk
      },
      include: [
        {
          model: Billing, as: 'billing',
          attributes: ['id', 'invoice_number', 'reservation_id'],
          include: [
            { model: Guest, as: 'guest', attributes: ['first_name', 'last_name'] },
            { model: Reservation, as: 'reservation', attributes: ['room_id', 'reservation_number'],
              include: [{ model: Room, as: 'room', attributes: ['room_number'] }],
            },
          ],
        },
        ...(req.db.User ? [{ model: req.db.User, as: 'receivedBy', attributes: ['full_name', 'username'], required: false }] : []),
      ],
      order: [['created_at', 'ASC']],
    });

    // kind matches how the totals are split: refund / advance (notes say advance) / checkout
    const paymentKind = (p) => {
      if (p.payment_type === 'refund') return 'refund';
      const banquet = String(p.billing?.invoice_number || '').startsWith('BQ-');
      const advance = !!(p.notes && p.notes.toLowerCase().includes('advance'));
      if (banquet) return advance ? 'banquet_advance' : 'banquet_payment';
      return advance ? 'advance' : 'checkout';
    };
    const paymentList = payments.map(p => ({
      kind: paymentKind(p),
      at: p.payment_date || p.created_at || p.createdAt,
      staff: p.receivedBy ? (p.receivedBy.full_name || p.receivedBy.username) : null,
      id: p.id,
      time: dayjs(p.payment_date || p.created_at).format('hh:mm A'),
      amount: parseFloat(p.amount) || 0,
      mode: p.payment_method,
      type: p.payment_type,
      notes: p.notes,
      reference: p.transaction_ref || null,
      guest_name: p.billing?.guest ? `${p.billing.guest.first_name} ${p.billing.guest.last_name}`.trim() : 'Walk-in',
      room_number: p.billing?.reservation?.room?.room_number || null,
      invoice_number: p.billing?.invoice_number || null,
      reservation_number: p.billing?.reservation?.reservation_number || null,
    }));

    // Payment summary by mode
    const paymentSummary = {
      cash: 0, card: 0, upi: 0, bank_transfer: 0, total: 0,
    };
    for (const p of paymentList) {
      const mode = p.mode || 'cash';
      if (paymentSummary[mode] !== undefined) paymentSummary[mode] += p.amount;
      paymentSummary.total += p.amount;
    }

    // 5. Advances collected today (from reservations created/updated today with advance)
    const advanceReservations = await Reservation.findAll({
      where: {
        advance_paid: { [Op.gt]: 0 },
        created_at: { [Op.between]: [dayStart, dayEnd] },
      },
      include: [
        { model: Guest, as: 'guest', attributes: ['first_name', 'last_name'] },
        { model: Room, as: 'room', attributes: ['room_number', 'room_type'] },
      ],
      order: [['created_at', 'ASC']],
    });

    const advances = advanceReservations.map(r => ({
      reservation_number: r.reservation_number,
      guest_name: r.guest ? `${r.guest.first_name} ${r.guest.last_name}`.trim() : 'Unknown',
      room_number: r.room?.room_number || null,
      room_type: r.room?.room_type || null,
      amount: parseFloat(r.advance_paid) || 0,
      check_in: r.check_in_date,
      check_out: r.check_out_date,
    }));

    const totalAdvances = advances.reduce((sum, a) => sum + a.amount, 0);

    // 6. Outstanding bills
    const outstandingBills = await Billing.findAll({
      where: { payment_status: { [Op.in]: ['unpaid', 'partial'] }, balance_due: { [Op.gt]: 0 } },
      include: [
        { model: Guest, as: 'guest', attributes: ['first_name', 'last_name'] },
        { model: Reservation, as: 'reservation', attributes: ['reservation_number'],
          include: [{ model: Room, as: 'room', attributes: ['room_number'] }],
        },
      ],
      order: [['balance_due', 'DESC']],
    });

    const outstanding = outstandingBills.map(b => ({
      invoice_number: b.invoice_number,
      guest_name: b.guest ? `${b.guest.first_name} ${b.guest.last_name}`.trim() : 'Unknown',
      room_number: b.reservation?.room?.room_number || null,
      grand_total: parseFloat(b.grand_total) || 0,
      paid_amount: parseFloat(b.paid_amount) || 0,
      balance_due: parseFloat(b.balance_due) || 0,
      status: b.payment_status,
    }));

    const totalOutstanding = outstanding.reduce((sum, o) => sum + o.balance_due, 0);

    // 7. Walk-in restaurant orders today (paid only — split by payment method)
    const restaurantOrders = await RestaurantOrder.findAll({
      where: {
        ...(isCurrentShift
          ? { [Op.or]: [
              { paid_at: { [Op.between]: [dayStart, dayEnd] } },
              { paid_at: null, created_at: { [Op.between]: [dayStart, dayEnd] } },
            ], ...notInBackfill }
          : { created_at: { [Op.between]: [dayStart, dayEnd] }, ...openOnly }),
        status: { [Op.ne]: 'cancelled' },
        room_id: null,
        payment_status: 'paid',
      },
      raw: true,
    });

    const restaurantByMethod = { cash: 0, card: 0, upi: 0, bank_transfer: 0 };
    for (const o of restaurantOrders) {
      const m = (o.payment_method || 'cash').toLowerCase();
      const amt = parseFloat(o.total) || 0;
      if (restaurantByMethod[m] !== undefined) restaurantByMethod[m] += amt;
      else restaurantByMethod.cash += amt; // fallback
    }
    Object.keys(restaurantByMethod).forEach(k => { restaurantByMethod[k] = Math.round(restaurantByMethod[k] * 100) / 100; });
    const totalRestaurantBills = Math.round(restaurantOrders.reduce((sum, o) => sum + (parseFloat(o.total) || 0), 0) * 100) / 100;

    // Money of this past date left out above because a saved report already counted it — only mentioned
    let closedMoney = null;
    if ('shift_handover_id' in openOnly) {
      const inDay = { [Op.between]: [dayStart, dayEnd] };
      const closed = { [Op.ne]: null };
      const [pays, orders] = await Promise.all([
        Payment.findAll({
          where: { payment_date: inDay, shift_handover_id: closed, payment_method: { [Op.ne]: 'ota_collected' } },
          attributes: ['shift_handover_id'], raw: true,
        }),
        RestaurantOrder.findAll({
          where: { created_at: inDay, shift_handover_id: closed, room_id: null, payment_status: 'paid', status: { [Op.ne]: 'cancelled' } },
          attributes: ['shift_handover_id'], raw: true,
        }),
      ]);
      const rows = [...pays, ...orders];
      if (rows.length) {
        const reps = await ShiftHandover.findAll({
          where: { id: [...new Set(rows.map((r) => r.shift_handover_id))] }, attributes: ['report_number'], raw: true,
        });
        closedMoney = { count: rows.length, reports: reps.map((r) => r.report_number).filter(Boolean) };
      }
    }

    // Walk-in restaurant bills NOT yet paid (no payment mode) — not counted above; warn before closing
    const unpaidRestaurantOrders = await RestaurantOrder.findAll({
      where: {
        room_id: null,
        status: { [Op.ne]: 'cancelled' },
        payment_status: { [Op.ne]: 'paid' },
        created_at: { [Op.gte]: dayjs(dayEnd).subtract(7, 'day').toDate(), [Op.lte]: dayEnd },
      },
      attributes: ['id', 'order_number', 'total', 'created_at'],
      order: [['created_at', 'ASC']],
      raw: true,
    });
    const unpaidRestaurantTotal = Math.round(unpaidRestaurantOrders.reduce((s, o) => s + (parseFloat(o.total) || 0), 0) * 100) / 100;

    // 8. Non-advance payments today (checkout payments + in-house partial payments)
    const checkoutPayments = await Payment.findAll({
      where: {
        [Op.and]: [
          paymentWindow,
          { payment_type: { [Op.ne]: 'refund' } },
          { payment_method: { [Op.ne]: 'ota_collected' } },
          { [Op.or]: [
            { notes: null },
            { notes: { [Op.notLike]: '%advance%' } },
          ] },
        ],
      },
      raw: true,
    });

    const totalCheckoutBalance = Math.round(
      checkoutPayments.reduce((sum, p) => sum + (parseFloat(p.amount) || 0), 0) * 100
    ) / 100;

    // 9. Refunds issued today
    const refundPayments = await Payment.findAll({
      where: {
        ...paymentWindow,
        payment_type: 'refund',
        payment_method: { [Op.ne]: 'ota_collected' },
      },
      raw: true,
    });
    const totalRefunds = Math.round(refundPayments.reduce((sum, p) => sum + (parseFloat(p.amount) || 0), 0) * 100) / 100;

    // Split refunds by payment method
    const refundsByMethod = { cash: 0, card: 0, upi: 0, bank_transfer: 0 };
    for (const p of refundPayments) {
      const m = p.payment_method || 'cash';
      if (refundsByMethod[m] !== undefined) refundsByMethod[m] += parseFloat(p.amount) || 0;
    }
    const refundsByMethodRounded = Object.fromEntries(
      Object.entries(refundsByMethod).map(([k, v]) => [k, Math.round(v * 100) / 100])
    );

    // 10. HR handovers since last saved shift
    const { HrHandover } = req.db;
    const hrHandovers = await HrHandover.findAll({
      where: isCurrentShift
        ? {
            shift_handover_id: null,
            created_at: { [Op.between]: [dayStart, dayEnd] },
            shift_date: { [Op.gte]: dayjs(dayStart).format('YYYY-MM-DD') },
          }
        // Past date: an entry belongs to the date it was recorded for, even when typed in days later
        : { shift_date: reportDate, shift_handover_id: null, created_at: { [Op.gte]: dayStart } },
      order: [['created_at', 'ASC']],
      raw: true,
    });
    const totalHrHandover = Math.round(hrHandovers.reduce((s, r) => s + (parseFloat(r.amount) || 0), 0) * 100) / 100;

    // 10b. Other money received this shift (cash from an OTA, misc income)
    const { OtherReceipt } = req.db;
    const otherReceipts = OtherReceipt ? await OtherReceipt.findAll({
      where: isCurrentShift
        ? {
            shift_handover_id: null,
            created_at: { [Op.between]: [dayStart, dayEnd] },
            shift_date: { [Op.gte]: dayjs(dayStart).format('YYYY-MM-DD') },
          }
        // Past date: an entry belongs to the date it was recorded for, even when typed in days later
        : { shift_date: reportDate, shift_handover_id: null, created_at: { [Op.gte]: dayStart } },
      order: [['created_at', 'ASC']],
      raw: true,
    }).catch((err) => {
      // Table not created yet (run scripts/createNewTables.js) — the report must still open
      logger.error(`Format A: other receipts unavailable: ${err.message}`);
      return [];
    }) : [];
    const otherReceiptsByMethod = { cash: 0, card: 0, upi: 0, bank_transfer: 0 };
    for (const r of otherReceipts) {
      const m = r.payment_method || 'cash';
      if (otherReceiptsByMethod[m] !== undefined) otherReceiptsByMethod[m] = Math.round((otherReceiptsByMethod[m] + (parseFloat(r.amount) || 0)) * 100) / 100;
    }

    // 11. Expenses paid by the Front Office from its cash (also shown in HR's Format B)
    const { ExpenseEntry } = req.db;
    const foExpenses = ExpenseEntry ? await ExpenseEntry.findAll({
      where: isCurrentShift
        ? {
            paid_by: 'front_office',
            shift_handover_id: null,
            created_at: { [Op.between]: [dayStart, dayEnd] },
            expense_date: { [Op.gte]: dayjs(dayStart).format('YYYY-MM-DD') },
          }
        : { paid_by: 'front_office', expense_date: reportDate, shift_handover_id: null },
      order: [['created_at', 'ASC']],
      raw: true,
    }) : [];
    // Expenses dated this day that a closed shift already counted (e.g. entered before a late close
    // of the previous shift) — not counted here, only mentioned. They are still in HR's expenses.
    let closedFoExpenses = null;
    if (ExpenseEntry) {
      const closed = await ExpenseEntry.findAll({
        where: { paid_by: 'front_office', expense_date: reportDate, shift_handover_id: { [Op.ne]: null } },
        attributes: ['amount', 'shift_handover_id'],
        raw: true,
      });
      if (closed.length) {
        const ids = [...new Set(closed.map(e => e.shift_handover_id))];
        const reps = await ShiftHandover.findAll({ where: { id: ids }, attributes: ['report_number'], raw: true });
        closedFoExpenses = {
          count: closed.length,
          amount: Math.round(closed.reduce((s, e) => s + (parseFloat(e.amount) || 0), 0) * 100) / 100,
          reports: reps.map(r => r.report_number).filter(Boolean),
        };
      }
    }
    const totalFoExpenses = Math.round(foExpenses.reduce((s, e) => s + (parseFloat(e.amount) || 0), 0) * 100) / 100;
    // Mark expenses already reversed in a later shift (their reversal carries bill_reference REV-<id>)
    if (foExpenses.length) {
      const revs = await ExpenseEntry.findAll({
        where: { bill_reference: foExpenses.map(e => `REV-${e.id}`) },
        attributes: ['bill_reference', 'expense_date'],
        raw: true,
      });
      const revOn = new Map(revs.map(r => [r.bill_reference, r.expense_date]));
      foExpenses.forEach(e => { e.reversed_on = revOn.get(`REV-${e.id}`) || null; });
    }

    // Payment method breakdown for today's non-refund payments (for cash reconciliation)
    const allPaymentsToday = await Payment.findAll({
      where: {
        ...paymentWindow,
        payment_type: { [Op.ne]: 'refund' },
        payment_method: { [Op.ne]: 'ota_collected' },
      },
      raw: true,
    });
    const collectionByMethod = { cash: 0, card: 0, upi: 0, bank_transfer: 0 };
    // Also split by type: advance vs non-advance
    const cashAdvances = { cash: 0, card: 0, upi: 0, bank_transfer: 0 };
    const cashCheckout = { cash: 0, card: 0, upi: 0, bank_transfer: 0 };
    for (const p of allPaymentsToday) {
      const m = p.payment_method || 'cash';
      const amt = parseFloat(p.amount) || 0;
      if (collectionByMethod[m] !== undefined) collectionByMethod[m] += amt;
      const isAdvance = p.notes && p.notes.toLowerCase().includes('advance');
      if (isAdvance) {
        if (cashAdvances[m] !== undefined) cashAdvances[m] += amt;
      } else {
        if (cashCheckout[m] !== undefined) cashCheckout[m] += amt;
      }
    }
    const roundObj = (obj) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, Math.round(v * 100) / 100]));
    // Merge walk-in restaurant collections into collection_by_method (so Digital Transactions shows them)
    Object.keys(restaurantByMethod).forEach(k => {
      if (collectionByMethod[k] !== undefined) collectionByMethod[k] += restaurantByMethod[k];
    });
    const collectionByMethodRounded = roundObj(collectionByMethod);
    const cashAdvancesRounded = roundObj(cashAdvances);
    const cashCheckoutRounded = roundObj(cashCheckout);

    res.json({
      report_name: 'Format A - Shift Handover Report',
      report_date: reportDate,
      generated_at: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      generated_by: req.user?.username || 'System',
      previous_closing_balance: previousClosingBalance,
      is_current_shift: isCurrentShift,
      last_report_number: lastHandover?.report_number || null,
      period_start: dayjs(dayStart).format('YYYY-MM-DD HH:mm:ss'),
      period_end: dayjs(dayEnd).format('YYYY-MM-DD HH:mm:ss'),
      ...(await findSkippedDates(ShiftHandover, reportDate)),
      shifts_saved_today: (await ShiftHandover.findAll({
        where: {
          shift_date: reportDate,
          report_number: { [Op.regexp]: '^FA-[0-9]+$' },
        },
        attributes: ['shift', 'report_number'],
        raw: true,
      })),

      room_summary: roomSummary,
      rooms: roomList,

      check_ins: checkIns.map(r => ({
        reservation_number: r.reservation_number,
        guest_name: r.guest ? `${r.guest.first_name} ${r.guest.last_name}`.trim() : 'Unknown',
        room_number: r.room?.room_number,
        room_type: r.room?.room_type,
        check_in_time: dayjs(r.actual_check_in).format('hh:mm A'),
        advance_paid: parseFloat(r.advance_paid) || 0,
      })),
      check_ins_count: checkIns.length,

      check_outs: checkOuts.map(r => ({
        reservation_number: r.reservation_number,
        guest_name: r.guest ? `${r.guest.first_name} ${r.guest.last_name}`.trim() : 'Unknown',
        room_number: r.room?.room_number,
        room_type: r.room?.room_type,
        check_out_time: dayjs(r.actual_check_out).format('hh:mm A'),
      })),
      check_outs_count: checkOuts.length,

      payments: paymentList,
      payment_summary: paymentSummary,

      advances,
      total_advances: totalAdvances,

      outstanding,
      total_outstanding: totalOutstanding,

      total_restaurant_bills: totalRestaurantBills,
      restaurant_orders_count: restaurantOrders.length,
      unpaid_restaurant_orders: unpaidRestaurantOrders,
      unpaid_restaurant_total: unpaidRestaurantTotal,
      total_checkout_balance: totalCheckoutBalance,
      total_refunds: totalRefunds,
      total_hr_handover: totalHrHandover,
      hr_handovers: hrHandovers,
      other_receipts: otherReceipts,
      other_receipts_by_method: otherReceiptsByMethod,
      fo_expenses: foExpenses,
      total_fo_expenses: totalFoExpenses,
      closed_fo_expenses: closedFoExpenses,
      closed_money: closedMoney,
      collection_by_method: collectionByMethodRounded,
      cash_advances_by_method: cashAdvancesRounded,
      cash_checkout_by_method: cashCheckoutRounded,
      restaurant_by_method: restaurantByMethod,
      refunds_by_method: refundsByMethodRounded,
      restaurant_orders: restaurantOrders.map(o => ({
        order_number: o.order_number,
        at: o.paid_at || o.created_at,
        mode: (o.payment_method || 'cash').toLowerCase(),
        amount: parseFloat(o.total) || 0,
      })),
    });
  } catch (error) {
    next(error);
  }
};

// GET /cash-ledger — Front office cash ledger with running balance
const getCashLedger = async (req, res, next) => {
  try {
    const { Payment, RestaurantOrder, HrHandover, GpayTransfer, Reservation, Billing, Guest, Room, ShiftHandover } = req.db;
    const { from, to } = req.query;
    const fromDate = from ? dayjs(from).startOf('day').toDate() : dayjs().subtract(7, 'day').startOf('day').toDate();
    const toDate = to ? dayjs(to).endOf('day').toDate() : dayjs().endOf('day').toDate();

    const entries = [];

    // 1. Room billing payments (all methods)
    const cashPayments = await Payment.findAll({
      where: {
        created_at: { [Op.between]: [fromDate, toDate] },
        payment_method: { [Op.ne]: 'ota_collected' }, // OTA commission / payouts never pass through the front desk
      },
      include: [{
        model: Billing, as: 'billing',
        attributes: ['invoice_number', 'reservation_id'],
        include: [
          { model: Guest, as: 'guest', attributes: ['first_name', 'last_name'] },
          { model: Reservation, as: 'reservation', attributes: ['reservation_number', 'status', 'actual_check_out'], include: [{ model: Room, as: 'room', attributes: ['room_number'] }] },
        ],
      }],
    });
    for (const p of cashPayments) {
      const guest = p.billing?.guest ? `${p.billing.guest.first_name} ${p.billing.guest.last_name}`.trim() : 'Guest';
      const room = p.billing?.reservation?.room?.room_number;
      const resStatus = p.billing?.reservation?.status;
      const actualCheckout = p.billing?.reservation?.actual_check_out;
      const isRefund = p.payment_type === 'refund';
      const isAdvance = p.notes && p.notes.toLowerCase().includes('advance');
      const isBanquet = String(p.billing?.invoice_number || '').startsWith('BQ-');
      // Determine payment label
      let label;
      if (isRefund) label = 'Refund';
      else if (isAdvance) label = 'Advance';
      else if (resStatus === 'checked_out' || actualCheckout) label = 'Checkout Payment';
      else if (resStatus === 'checked_in') label = 'Partial Payment';
      else label = 'Payment';
      entries.push({
        time: p.created_at || p.createdAt,
        type: isRefund ? 'OUT' : 'IN',
        category: isRefund ? 'Refund' : (isBanquet ? 'Banquet' : 'Room Payment'),
        mode: p.payment_method || 'cash',
        description: isBanquet
          ? `${guest} · ${p.notes || 'Banquet'}`
          : `${guest}${room ? ' · Room ' + room : ''} · ${label}${p.notes && !isAdvance ? ' · ' + p.notes : ''}`,
        reference: p.billing?.invoice_number || `PAY-${p.id}`,
        amount: parseFloat(p.amount) || 0,
        shift_handover_id: p.shift_handover_id,
      });
    }

    // 2. Walk-in restaurant bills (all methods)
    const restaurantCash = await RestaurantOrder.findAll({
      where: {
        room_id: null,
        payment_status: 'paid',
        status: { [Op.ne]: 'cancelled' },
        paid_at: { [Op.between]: [fromDate, toDate] },
      },
      raw: true,
    });
    for (const o of restaurantCash) {
      entries.push({
        time: o.paid_at,
        type: 'IN',
        category: 'Restaurant',
        mode: o.payment_method || 'cash',
        description: `Walk-in Bill ${o.order_number}`,
        reference: o.order_number,
        amount: parseFloat(o.total) || 0,
        shift_handover_id: o.shift_handover_id,
      });
    }

    // 2b. Other money received (cash from an OTA, misc income)
    if (req.db.OtherReceipt) {
      const others = await req.db.OtherReceipt.findAll({
        where: { created_at: { [Op.between]: [fromDate, toDate] } },
        raw: true,
      }).catch((err) => { logger.error(`Cash ledger: other receipts unavailable: ${err.message}`); return []; });
      for (const o of others) {
        entries.push({
          time: o.created_at || o.createdAt,
          type: 'IN',
          category: 'Other Receipt',
          mode: o.payment_method || 'cash',
          description: [o.source, o.received_from, o.notes].filter(Boolean).join(' · '),
          reference: `OR-${o.id}`,
          amount: parseFloat(o.amount) || 0,
          shift_handover_id: o.shift_handover_id,
        });
      }
    }

    // 3. HR handovers (cash going OUT to HR)
    const hrHandovers = await HrHandover.findAll({
      where: { created_at: { [Op.between]: [fromDate, toDate] } },
      raw: true,
    });
    for (const h of hrHandovers) {
      entries.push({
        time: h.created_at || h.createdAt,
        type: 'OUT',
        category: 'Given to HR',
        mode: 'cash',
        description: h.notes || 'HR Handover',
        reference: `HR-${h.id}`,
        amount: parseFloat(h.amount) || 0,
        shift_handover_id: h.shift_handover_id,
      });
    }

    // 4. GPay transfers (cash going OUT to bank/GPay)
    const gpay = await GpayTransfer.findAll({
      where: { created_at: { [Op.between]: [fromDate, toDate] } },
      raw: true,
    });
    for (const g of gpay) {
      entries.push({
        time: g.created_at || g.createdAt,
        type: 'OUT',
        category: 'GPay Transfer',
        mode: 'gpay',
        description: g.notes || 'GPay Transfer',
        reference: `GP-${g.id}`,
        amount: parseFloat(g.amount) || 0,
        shift_handover_id: g.shift_handover_id,
      });
    }

    // 5. Shift handovers — money out (CC, deposited in SBI from tasks_pending JSON)
    const shifts = await ShiftHandover.findAll({
      where: {
        report_number: { [Op.regexp]: '^FA-[0-9]+$' },
        created_at: { [Op.between]: [fromDate, toDate] },
      },
      order: [['created_at', 'ASC']],
      raw: true,
    });
    for (const sh of shifts) {
      try {
        const tasks = typeof sh.tasks_pending === 'string' ? JSON.parse(sh.tasks_pending) : (sh.tasks_pending || {});
        if (parseFloat(tasks.cc_received) > 0) {
          entries.push({
            time: sh.created_at || sh.createdAt,
            type: 'OUT',
            category: 'Card Settlement',
            mode: 'card',
            description: `${sh.report_number} - Card payments`,
            reference: sh.report_number,
            amount: parseFloat(tasks.cc_received),
            shift_handover_id: sh.id,
          });
        }
        if (parseFloat(tasks.deposited_in_bank) > 0) {
          entries.push({
            time: sh.created_at || sh.createdAt,
            type: 'OUT',
            category: 'Deposited in SBI',
            mode: 'bank',
            description: `${sh.report_number} - Bank deposit`,
            reference: sh.report_number,
            amount: parseFloat(tasks.deposited_in_bank),
            shift_handover_id: sh.id,
          });
        }
      } catch {}
    }

    // Which Format A each entry belongs to. Saved shifts tag their transactions; for any entry
    // not tagged (older data), use the first real shift close after it. None = still open shift.
    const allFa = await ShiftHandover.findAll({
      where: { report_number: { [Op.regexp]: '^FA-[0-9]+$' } },
      attributes: ['id', 'report_number', 'shift', 'shift_date', 'created_at'],
      order: [['created_at', 'ASC']],
      raw: true,
    });
    const faById = new Map(allFa.map(h => [h.id, h]));
    const realCloses = allFa.filter(h => isRealFaClose(h, allFa));
    const shiftInfo = (h, inferred) => h && ({
      id: h.id, report_number: h.report_number, shift: h.shift,
      shift_date: h.shift_date, closed_at: h.created_at || h.createdAt, inferred: !!inferred,
    });
    for (const e of entries) {
      const tagged = e.shift_handover_id ? faById.get(e.shift_handover_id) : null;
      if (tagged) { e.format_a = shiftInfo(tagged, false); continue; }
      const t = new Date(e.time);
      const close = realCloses.find(h => new Date(h.created_at || h.createdAt) >= t);
      e.format_a = close ? shiftInfo(close, true) : null; // null = open shift (not closed yet)
    }

    // Sort chronologically and compute running balance
    entries.sort((a, b) => new Date(a.time) - new Date(b.time));
    let runningBalance = 0;
    for (const e of entries) {
      if (e.type === 'IN') runningBalance += e.amount;
      else runningBalance -= e.amount;
      e.running_balance = Math.round(runningBalance * 100) / 100;
      e.amount = Math.round(e.amount * 100) / 100;
    }

    const totalIn = Math.round(entries.filter(e => e.type === 'IN').reduce((s, e) => s + e.amount, 0) * 100) / 100;
    const totalOut = Math.round(entries.filter(e => e.type === 'OUT').reduce((s, e) => s + e.amount, 0) * 100) / 100;

    // Opening balance — closing of the most recent shift on or before the day before `from`
    const dayBeforeFrom = dayjs(fromDate).subtract(1, 'day').format('YYYY-MM-DD');
    const prevShift = await ShiftHandover.findOne({
      where: {
        report_number: { [Op.ne]: null },
        shift_date: { [Op.lte]: dayBeforeFrom },
      },
      order: [['shift_date', 'DESC'], ['created_at', 'DESC']],
      raw: true,
    });
    const openingBalance = prevShift ? parseFloat(prevShift.cash_in_hand) || 0 : 0;
    const closingBalance = Math.round((openingBalance + totalIn - totalOut) * 100) / 100;

    // Apply opening balance to running balances
    for (const e of entries) {
      e.running_balance = Math.round((e.running_balance + openingBalance) * 100) / 100;
    }

    res.json({
      from: dayjs(fromDate).format('YYYY-MM-DD'),
      to: dayjs(toDate).format('YYYY-MM-DD'),
      entries,
      summary: {
        opening_balance: openingBalance,
        total_in: totalIn,
        total_out: totalOut,
        closing_balance: closingBalance,
        net: Math.round((totalIn - totalOut) * 100) / 100,
        count: entries.length,
      },
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  list,
  create,
  getPending,
  accept,
  reject,
  getById,
  getStats,
  getFormatA,
  getCashLedger,
  createHrHandover,
  createOtherReceipt,
  deleteOtherReceipt,
  listHrHandovers,
  deleteHrHandover,
};
