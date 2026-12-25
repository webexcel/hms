const { Op } = require('sequelize');
const dayjs = require('dayjs');

// Reports for HR expenses (Format B side) and restaurant orders, for a date range (both inclusive).
// Each one also returns the totals for the period of the same length just before, for comparison.
//
//   GET /reports/expenses?from=&to=    — expenses by expense date; HR money in/out by its own date
//   GET /reports/restaurant?from=&to=  — orders by the time they were placed (hotel time, IST)

const r2 = (n) => Math.round((parseFloat(n) || 0) * 100) / 100;
const num = (n) => parseFloat(n) || 0;
const TZ = 'Asia/Kolkata';
const dateStr = (d) => {
  if (!d) return null;
  if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  const dt = d instanceof Date ? d : new Date(d);
  return Number.isNaN(dt.getTime()) ? null : dt.toLocaleDateString('en-CA', { timeZone: TZ });
};
const istHour = (d) => parseInt(new Date(d).toLocaleString('en-GB', { timeZone: TZ, hour: '2-digit', hour12: false }), 10) % 24;
const change = (now, before) => (before ? r2(((now - before) / before) * 100) : null);

// Purchases that go into the kitchen, for the food cost % (kitchen purchases ÷ restaurant sales)
const KITCHEN_CATEGORIES = ['Vegetables', 'Groceries', 'Milk & Dairy', 'Meat & Fish'];

function parseRange(req) {
  const from = dayjs(req.query.from);
  const to = dayjs(req.query.to);
  if (!from.isValid() || !to.isValid()) return { error: 'from and to dates are required (YYYY-MM-DD)' };
  if (to.isBefore(from, 'day')) return { error: '"To" date is before "From" date' };
  if (to.diff(from, 'day') > 400) return { error: 'Pick a range of at most 400 days' };
  const days = to.diff(from, 'day') + 1;
  const prevTo = from.subtract(1, 'day');
  const prevFrom = prevTo.subtract(days - 1, 'day');
  const dates = [];
  for (let d = from; !d.isAfter(to, 'day'); d = d.add(1, 'day')) dates.push(d.format('YYYY-MM-DD'));
  return {
    fromS: from.format('YYYY-MM-DD'),
    toS: to.format('YYYY-MM-DD'),
    prevFromS: prevFrom.format('YYYY-MM-DD'),
    prevToS: prevTo.format('YYYY-MM-DD'),
    days,
    dates,
    at: (s) => new Date(`${s}T00:00:00+05:30`),
    endAt: (s) => new Date(`${dayjs(s).add(1, 'day').format('YYYY-MM-DD')}T00:00:00+05:30`),
  };
}

async function userNames(User, ids) {
  const list = [...new Set(ids.filter(Boolean))];
  if (!list.length) return new Map();
  const users = await User.findAll({ where: { id: list }, attributes: ['id', 'full_name', 'username'], raw: true });
  return new Map(users.map(u => [u.id, u.full_name || u.username]));
}

// Restaurant sales (not cancelled) between two IST dates — used for the food cost %
async function restaurantSales(RestaurantOrder, rg, fromS, toS) {
  const rows = await RestaurantOrder.findAll({
    where: { status: { [Op.ne]: 'cancelled' }, created_at: { [Op.gte]: rg.at(fromS), [Op.lt]: rg.endAt(toS) } },
    attributes: ['subtotal', 'total'],
    raw: true,
  });
  return { subtotal: r2(rows.reduce((s, o) => s + num(o.subtotal), 0)), total: r2(rows.reduce((s, o) => s + num(o.total), 0)), orders: rows.length };
}

// ── HR expenses ─────────────────────────────────────────────────────
const expenses = async (req, res, next) => {
  try {
    const rg = parseRange(req);
    if (rg.error) return res.status(400).json({ message: rg.error });
    const { ExpenseEntry, ExpenseReport, HrHandover, GpayTransfer, BankWithdrawal, BankDeposit, RestaurantOrder, User } = req.db;
    const { fromS, toS, prevFromS, prevToS } = rg;

    const [entries, prevEntries] = await Promise.all([
      ExpenseEntry.findAll({ where: { expense_date: { [Op.between]: [fromS, toS] } }, order: [['expense_date', 'ASC'], ['created_at', 'ASC']], raw: true }),
      ExpenseEntry.findAll({ where: { expense_date: { [Op.between]: [prevFromS, prevToS] } }, attributes: ['category', 'amount'], raw: true }),
    ]);
    const names = await userNames(User, entries.map(e => e.created_by));

    const total = r2(entries.reduce((s, e) => s + num(e.amount), 0));
    const prevTotal = r2(prevEntries.reduce((s, e) => s + num(e.amount), 0));
    const byHr = r2(entries.filter(e => e.paid_by !== 'front_office').reduce((s, e) => s + num(e.amount), 0));
    const byFo = r2(total - byHr);

    // By category, with the previous period
    const cat = {};
    for (const e of entries) {
      const k = e.category || 'Misc';
      cat[k] = cat[k] || { category: k, amount: 0, count: 0, prev_amount: 0, largest: 0 };
      cat[k].amount += num(e.amount);
      cat[k].count += 1;
      cat[k].largest = Math.max(cat[k].largest, num(e.amount));
    }
    for (const e of prevEntries) {
      const k = e.category || 'Misc';
      cat[k] = cat[k] || { category: k, amount: 0, count: 0, prev_amount: 0, largest: 0 };
      cat[k].prev_amount += num(e.amount);
    }
    const byCategory = Object.values(cat).map(c => ({
      ...c,
      amount: r2(c.amount),
      prev_amount: r2(c.prev_amount),
      largest: r2(c.largest),
      share_pct: total ? r2((c.amount / total) * 100) : 0,
      change_pct: change(c.amount, c.prev_amount),
    })).sort((a, b) => b.amount - a.amount);

    // Day by day, split by category
    const daily = rg.dates.map(date => ({ date, total: 0, count: 0, by_category: {} }));
    const dayIdx = new Map(daily.map((d, i) => [d.date, i]));
    for (const e of entries) {
      const d = daily[dayIdx.get(dateStr(e.expense_date))];
      if (!d) continue;
      d.total += num(e.amount);
      d.count += 1;
      const k = e.category || 'Misc';
      d.by_category[k] = r2((d.by_category[k] || 0) + num(e.amount));
    }
    daily.forEach(d => { d.total = r2(d.total); });

    // Paid to — who received the money
    const payees = {};
    for (const e of entries) {
      const k = (e.paid_to || '').trim() || null;
      if (!k) continue;
      const key = k.toLowerCase();
      payees[key] = payees[key] || { paid_to: k, amount: 0, count: 0 };
      payees[key].amount += num(e.amount);
      payees[key].count += 1;
    }
    const byPayee = Object.values(payees).map(p => ({ ...p, amount: r2(p.amount) })).sort((a, b) => b.amount - a.amount).slice(0, 15);

    // Entered by
    const staff = {};
    for (const e of entries) {
      const k = e.created_by || 0;
      staff[k] = staff[k] || { user: names.get(e.created_by) || 'Unknown', amount: 0, count: 0 };
      staff[k].amount += num(e.amount);
      staff[k].count += 1;
    }
    const byStaff = Object.values(staff).map(s => ({ ...s, amount: r2(s.amount) })).sort((a, b) => b.amount - a.amount);

    // Record quality: what makes an expense hard to check later
    const noPayee = entries.filter(e => !(e.paid_to || '').trim()).length;
    const noBill = entries.filter(e => !(e.bill_reference || '').trim()).length;
    const misc = entries.filter(e => (e.category || 'Misc') === 'Misc');
    const amounts = entries.map(e => num(e.amount)).sort((a, b) => a - b);
    const median = amounts.length ? amounts[Math.floor(amounts.length / 2)] : 0;
    // Same amount, same category, same day more than once — possible double entry
    const dupKey = {};
    for (const e of entries) {
      const k = `${dateStr(e.expense_date)}|${e.category}|${r2(e.amount)}`;
      (dupKey[k] = dupKey[k] || []).push(e.id);
    }
    const possibleDuplicates = Object.entries(dupKey).filter(([, ids]) => ids.length > 1).map(([k, ids]) => {
      const [date, category, amount] = k.split('|');
      return { date, category, amount: num(amount), count: ids.length, ids };
    });

    // HR cash: money in and out of HR's hands in the range
    const [handovers, gpay, withdrawals, deposits, reports, prevReport] = await Promise.all([
      HrHandover.findAll({ where: { shift_date: { [Op.between]: [fromS, toS] } }, attributes: ['amount'], raw: true }),
      GpayTransfer.findAll({ where: { transfer_date: { [Op.between]: [fromS, toS] } }, attributes: ['amount'], raw: true }),
      BankWithdrawal.findAll({ where: { withdrawal_date: { [Op.between]: [fromS, toS] } }, attributes: ['amount'], raw: true }),
      BankDeposit.findAll({ where: { deposit_date: { [Op.between]: [fromS, toS] } }, attributes: ['amount'], raw: true }),
      ExpenseReport.findAll({
        where: { report_date: { [Op.between]: [fromS, toS] }, report_number: { [Op.like]: 'FB-%' } },
        order: [['report_date', 'ASC']],
        raw: true,
      }),
      ExpenseReport.findOne({
        where: { report_date: { [Op.lt]: fromS }, report_number: { [Op.like]: 'FB-%' } },
        order: [['report_date', 'DESC'], ['created_at', 'DESC']],
        attributes: ['closing_balance', 'report_date', 'report_number'],
        raw: true,
      }),
    ]);
    const sum = (rows) => r2(rows.reduce((s, x) => s + num(x.amount), 0));
    const cashFlow = {
      opening_balance: prevReport ? r2(prevReport.closing_balance) : null,
      opening_from: prevReport ? prevReport.report_number : null,
      from_front_office: sum(handovers),
      from_gpay: sum(gpay),
      from_bank: sum(withdrawals),
      paid_by_front_office: byFo,
      to_bank: sum(deposits),
      spent: total,
    };
    cashFlow.total_in = r2(cashFlow.from_front_office + cashFlow.from_gpay + cashFlow.from_bank + cashFlow.paid_by_front_office);
    cashFlow.net = r2(cashFlow.total_in - cashFlow.spent - cashFlow.to_bank);
    const lastReport = reports[reports.length - 1];
    cashFlow.closing_balance = lastReport ? r2(lastReport.closing_balance) : null;
    cashFlow.closing_from = lastReport ? lastReport.report_number : null;
    const savedDays = new Set(reports.map(r => dateStr(r.report_date)));
    const today = dateStr(new Date());
    // Only days after the first HR report ever saved (before that the hotel wasn't closing HR days)
    const firstEver = prevReport ? fromS : (reports[0] ? dateStr(reports[0].report_date) : null);
    const daysWithoutReport = firstEver ? rg.dates.filter(d => d >= firstEver && d < today && !savedDays.has(d)) : [];

    // Food cost: kitchen purchases against restaurant sales
    const kitchenNow = byCategory.filter(c => KITCHEN_CATEGORIES.includes(c.category)).reduce((s, c) => s + c.amount, 0);
    const kitchenPrev = byCategory.filter(c => KITCHEN_CATEGORIES.includes(c.category)).reduce((s, c) => s + c.prev_amount, 0);
    const [salesNow, salesPrev] = await Promise.all([
      restaurantSales(RestaurantOrder, rg, fromS, toS),
      restaurantSales(RestaurantOrder, rg, prevFromS, prevToS),
    ]);

    const biggestDay = daily.reduce((b, d) => (d.total > (b?.total || 0) ? d : b), null);

    res.json({
      from: fromS,
      to: toS,
      days: rg.days,
      previous: { from: prevFromS, to: prevToS, total: prevTotal },
      summary: {
        total,
        count: entries.length,
        per_day: r2(total / rg.days),
        change_pct: change(total, prevTotal),
        paid_by_hr: byHr,
        paid_by_fo: byFo,
        median_entry: r2(median),
        biggest_day: biggestDay ? { date: biggestDay.date, total: biggestDay.total } : null,
      },
      food_cost: {
        categories: KITCHEN_CATEGORIES,
        purchases: r2(kitchenNow),
        sales: salesNow.subtotal,
        pct: salesNow.subtotal ? r2((kitchenNow / salesNow.subtotal) * 100) : null,
        prev_purchases: r2(kitchenPrev),
        prev_sales: salesPrev.subtotal,
        prev_pct: salesPrev.subtotal ? r2((kitchenPrev / salesPrev.subtotal) * 100) : null,
      },
      quality: {
        no_payee: noPayee,
        no_bill: noBill,
        misc_count: misc.length,
        misc_amount: r2(misc.reduce((s, e) => s + num(e.amount), 0)),
        possible_duplicates: possibleDuplicates,
        days_without_report: daysWithoutReport,
      },
      by_category: byCategory,
      by_payee: byPayee,
      by_staff: byStaff,
      daily,
      cash_flow: cashFlow,
      reports: reports.map(r => ({
        report_number: r.report_number,
        report_date: dateStr(r.report_date),
        opening_balance: r2(r.opening_balance),
        total_in: r2(r.total_in),
        total_expenses: r2(r.total_expenses),
        cash_to_bank: r2(r.cash_to_bank),
        closing_balance: r2(r.closing_balance),
      })),
      entries: entries.map(e => ({
        id: e.id,
        date: dateStr(e.expense_date),
        category: e.category,
        description: e.description,
        amount: r2(e.amount),
        paid_to: e.paid_to,
        bill_reference: e.bill_reference,
        paid_by: e.paid_by,
        entered_by: names.get(e.created_by) || null,
        in_report: !!e.expense_report_id,
        large: median > 0 && num(e.amount) >= Math.max(median * 5, 2000),
      })),
    });
  } catch (error) {
    next(error);
  }
};

// ── Restaurant ──────────────────────────────────────────────────────
const TYPE_LABELS = { dine_in: 'Dine-in', room_service: 'Room service', takeaway: 'Takeaway' };
const CATEGORY_LABEL = (c) => (c ? String(c).replace(/_/g, ' ').replace(/\b\w/g, x => x.toUpperCase()) : 'Typed in (not on menu)');

const restaurant = async (req, res, next) => {
  try {
    const rg = parseRange(req);
    if (rg.error) return res.status(400).json({ message: rg.error });
    const { RestaurantOrder, RestaurantOrderItem, MenuItem, Room, User } = req.db;
    const { fromS, toS, prevFromS, prevToS } = rg;

    const [orders, prevOrders, menu] = await Promise.all([
      RestaurantOrder.findAll({ where: { created_at: { [Op.gte]: rg.at(fromS), [Op.lt]: rg.endAt(toS) } }, order: [['created_at', 'ASC']], raw: true }),
      RestaurantOrder.findAll({
        where: { created_at: { [Op.gte]: rg.at(prevFromS), [Op.lt]: rg.endAt(prevToS) } },
        attributes: ['id', 'status', 'subtotal', 'total'],
        raw: true,
      }),
      MenuItem.findAll({ attributes: ['id', 'name', 'category', 'price', 'is_veg', 'is_available'], raw: true }),
    ]);
    const ids = orders.map(o => o.id);
    const items = ids.length ? await RestaurantOrderItem.findAll({ where: { order_id: ids }, raw: true }) : [];
    const rooms = await Room.findAll({ attributes: ['id', 'room_number'], raw: true });
    const roomNo = new Map(rooms.map(r => [r.id, r.room_number]));
    const names = await userNames(User, orders.map(o => o.created_by));
    const menuById = new Map(menu.map(m => [m.id, m]));
    const itemsByOrder = {};
    items.forEach(i => { (itemsByOrder[i.order_id] = itemsByOrder[i.order_id] || []).push(i); });

    const live = orders.filter(o => o.status !== 'cancelled');
    const cancelled = orders.filter(o => o.status === 'cancelled');
    const liveIds = new Set(live.map(o => o.id));
    const sales = r2(live.reduce((s, o) => s + num(o.total), 0));
    const net = r2(live.reduce((s, o) => s + num(o.subtotal), 0));
    const tax = r2(live.reduce((s, o) => s + num(o.tax_amount), 0));
    const prevLive = prevOrders.filter(o => o.status !== 'cancelled');
    const prevSales = r2(prevLive.reduce((s, o) => s + num(o.total), 0));
    const liveItems = items.filter(i => liveIds.has(i.order_id));
    const itemsSold = liveItems.reduce((s, i) => s + (parseInt(i.quantity, 10) || 0), 0);

    // How it was paid
    const pay = { cash: 0, upi: 0, card: 0, other: 0, room_bill: 0, unpaid: 0 };
    const payCount = { cash: 0, upi: 0, card: 0, other: 0, room_bill: 0, unpaid: 0 };
    for (const o of live) {
      let k;
      if (o.posted_to_room) k = 'room_bill';
      else if (o.payment_status === 'paid') k = ['cash', 'upi', 'card'].includes(o.payment_method) ? o.payment_method : 'other';
      else k = 'unpaid';
      pay[k] += num(o.total);
      payCount[k] += 1;
    }
    Object.keys(pay).forEach(k => { pay[k] = r2(pay[k]); });

    // By order type
    const types = {};
    for (const o of live) {
      const k = o.order_type || 'dine_in';
      types[k] = types[k] || { type: k, label: TYPE_LABELS[k] || k, orders: 0, sales: 0 };
      types[k].orders += 1;
      types[k].sales += num(o.total);
    }
    const byType = Object.values(types).map(t => ({ ...t, sales: r2(t.sales), avg: t.orders ? r2(t.sales / t.orders) : 0 })).sort((a, b) => b.sales - a.sales);

    // Items and categories
    const itemAgg = {};
    const catAgg = {};
    for (const i of liveItems) {
      const m = i.menu_item_id ? menuById.get(i.menu_item_id) : null;
      const key = m ? `m${m.id}` : `t${(i.item_name || '').toLowerCase()}`;
      const qty = parseInt(i.quantity, 10) || 0;
      itemAgg[key] = itemAgg[key] || { name: m ? m.name : i.item_name, category: CATEGORY_LABEL(m?.category), is_veg: m ? !!m.is_veg : null, on_menu: !!m, qty: 0, sales: 0, orders: 0, menu_price: m ? r2(m.price) : null, below_menu: 0 };
      const a = itemAgg[key];
      a.qty += qty;
      a.sales += num(i.amount);
      a.orders += 1;
      if (m && num(i.unit_price) < num(m.price) - 0.01) a.below_menu += qty;
      const c = CATEGORY_LABEL(m?.category);
      catAgg[c] = catAgg[c] || { category: c, qty: 0, sales: 0 };
      catAgg[c].qty += qty;
      catAgg[c].sales += num(i.amount);
    }
    const itemSales = r2(liveItems.reduce((s, i) => s + num(i.amount), 0));
    const byItem = Object.values(itemAgg).map(a => ({ ...a, sales: r2(a.sales), share_pct: itemSales ? r2((a.sales / itemSales) * 100) : 0 })).sort((a, b) => b.sales - a.sales);
    const byCategory = Object.values(catAgg).map(c => ({ ...c, sales: r2(c.sales), share_pct: itemSales ? r2((c.sales / itemSales) * 100) : 0 })).sort((a, b) => b.sales - a.sales);
    const soldMenuIds = new Set(liveItems.map(i => i.menu_item_id).filter(Boolean));
    const notSold = menu.filter(m => m.is_available && !soldMenuIds.has(m.id))
      .map(m => ({ name: m.name, category: CATEGORY_LABEL(m.category), price: r2(m.price) }))
      .sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
    const typedItems = liveItems.filter(i => !i.menu_item_id);

    // When: day by day, hour of day, day of week
    const daily = rg.dates.map(date => ({ date, orders: 0, sales: 0, cancelled: 0 }));
    const dayIdx = new Map(daily.map((d, i) => [d.date, i]));
    const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, orders: 0, sales: 0 }));
    const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const dows = DOW.map((d, i) => ({ dow: i, label: d, orders: 0, sales: 0, days: 0 }));
    rg.dates.forEach(d => { dows[dayjs(d).day()].days += 1; });
    for (const o of orders) {
      const t = o.created_at || o.createdAt;
      const date = dateStr(t);
      const d = daily[dayIdx.get(date)];
      if (!d) continue;
      if (o.status === 'cancelled') { d.cancelled += 1; continue; }
      d.orders += 1;
      d.sales += num(o.total);
      const h = hours[istHour(t)];
      h.orders += 1;
      h.sales += num(o.total);
      const w = dows[dayjs(date).day()];
      w.orders += 1;
      w.sales += num(o.total);
    }
    daily.forEach(d => { d.sales = r2(d.sales); });
    hours.forEach(h => { h.sales = r2(h.sales); });
    dows.forEach(w => { w.sales = r2(w.sales); w.avg_sales = w.days ? r2(w.sales / w.days) : 0; });
    const busiestHour = hours.reduce((b, h) => (h.orders > (b?.orders || 0) ? h : b), null);
    const bestDay = daily.reduce((b, d) => (d.sales > (b?.sales || 0) ? d : b), null);

    // Cancelled orders — who and why (the cancel note reads "Cancelled by <name>: <reason>")
    const cancelledList = cancelled.map(o => {
      const m = /Cancelled by ([^:|]+):\s*([^|]*)/.exec(o.notes || '');
      return {
        id: o.id,
        order_number: o.order_number,
        date: dateStr(o.created_at || o.createdAt),
        type: TYPE_LABELS[o.order_type] || o.order_type,
        room: o.room_id ? roomNo.get(o.room_id) || null : null,
        total: r2(o.total),
        was_paid: o.payment_status === 'paid',
        payment_method: o.payment_method,
        cancelled_by: m ? m[1].trim() : null,
        reason: m ? m[2].trim() : (o.notes || null),
        items: (itemsByOrder[o.id] || []).map(i => `${i.quantity} × ${i.item_name}`).join(', '),
      };
    });
    const cancelledValue = r2(cancelled.reduce((s, o) => s + num(o.total), 0));

    // Still open: not paid, not on a room bill, not cancelled
    const now = Date.now();
    const unpaid = live.filter(o => !o.posted_to_room && o.payment_status !== 'paid').map(o => ({
      id: o.id,
      order_number: o.order_number,
      date: dateStr(o.created_at || o.createdAt),
      type: TYPE_LABELS[o.order_type] || o.order_type,
      room: o.room_id ? roomNo.get(o.room_id) || null : null,
      status: o.status,
      total: r2(o.total),
      hours_open: Math.floor((now - new Date(o.created_at || o.createdAt).getTime()) / 3600000),
    })).sort((a, b) => b.hours_open - a.hours_open);

    res.json({
      from: fromS,
      to: toS,
      days: rg.days,
      previous: { from: prevFromS, to: prevToS, sales: prevSales, orders: prevLive.length },
      summary: {
        orders: live.length,
        sales,
        net,
        tax,
        avg_order: live.length ? r2(sales / live.length) : 0,
        items_sold: itemsSold,
        items_per_order: live.length ? r2(itemsSold / live.length) : 0,
        per_day: r2(sales / rg.days),
        change_pct: change(sales, prevSales),
        orders_change_pct: change(live.length, prevLive.length),
        cancelled: cancelled.length,
        cancelled_value: cancelledValue,
        cancel_rate_pct: orders.length ? r2((cancelled.length / orders.length) * 100) : 0,
        cancelled_after_payment: cancelledList.filter(c => c.was_paid).length,
        unpaid: unpaid.length,
        unpaid_value: r2(unpaid.reduce((s, o) => s + o.total, 0)),
        typed_items: typedItems.length,
        typed_items_value: r2(typedItems.reduce((s, i) => s + num(i.amount), 0)),
        busiest_hour: busiestHour && busiestHour.orders ? busiestHour.hour : null,
        best_day: bestDay && bestDay.sales ? { date: bestDay.date, sales: bestDay.sales } : null,
      },
      payments: { amount: pay, count: payCount },
      by_type: byType,
      by_category: byCategory,
      by_item: byItem,
      not_sold: notSold,
      daily,
      hours,
      dows,
      cancelled: cancelledList,
      unpaid,
      orders: orders.map(o => ({
        id: o.id,
        order_number: o.order_number,
        time: o.created_at || o.createdAt,
        type: TYPE_LABELS[o.order_type] || o.order_type,
        room: o.room_id ? roomNo.get(o.room_id) || null : null,
        status: o.status,
        payment: o.status === 'cancelled' ? 'cancelled' : o.posted_to_room ? 'room_bill' : (o.payment_status === 'paid' ? (o.payment_method || 'paid') : 'unpaid'),
        items: (itemsByOrder[o.id] || []).reduce((s, i) => s + (parseInt(i.quantity, 10) || 0), 0),
        subtotal: r2(o.subtotal),
        tax: r2(o.tax_amount),
        total: r2(o.total),
        entered_by: names.get(o.created_by) || null,
      })),
    });
  } catch (error) {
    next(error);
  }
};

module.exports = { expenses, restaurant };
