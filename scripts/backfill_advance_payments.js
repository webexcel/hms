/**
 * One-time backfill: advances that were saved on a reservation (reservations.advance_paid)
 * but never recorded as a Payment row, so they are missing from Billing → Payment History,
 * the Cash Ledger and Shift Handover.
 *
 * Affected before the fix: group (multi-room) bookings not yet checked in, and
 * Billing → "Collect Advance".
 *
 * Usage (from the repo root):
 *   node scripts/backfill_advance_payments.js                      # dry run — lists only, changes nothing
 *   node scripts/backfill_advance_payments.js --apply              # create the missing payments
 *   node scripts/backfill_advance_payments.js --apply --method=123:upi,124:card
 *        (payment mode per reservation id; anything not listed is recorded as cash)
 *   --db=hotel_udhayam   tenant database (default hotel_udhayam)
 *
 * Rules:
 *  • Missing amount = advance_paid − payments already noted as "Advance" on the reservation's bill.
 *    Group bookings are compared as a whole (all rooms' advances vs all rooms' advance /
 *    "Group payment split" payments); a missing amount goes on the primary room's bill.
 *  • Reservations with no bill yet (booked, not checked in) get an empty bill created now, the same
 *    way the app does since the fix; check-in then fills it in without recording the advance twice.
 *  • Bills already fully paid are skipped and listed — check those by hand.
 *  • The payment is dated at the reservation's booking time, so it lands in the past in the
 *    Cash Ledger and does NOT change the current shift's Format A (unless booked after the last close).
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', 'server', '.env') });
const mysql = require('mysql2/promise');

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const dbArg = args.find(a => a.startsWith('--db='));
const DB = dbArg ? dbArg.slice(5) : 'hotel_udhayam';
const methodArg = args.find(a => a.startsWith('--method='));
const METHODS = ['cash', 'card', 'upi', 'bank_transfer'];
const methodFor = {};
if (methodArg) {
  methodArg.slice(9).split(',').forEach(pair => {
    const [id, m] = pair.split(':');
    if (id && METHODS.includes(m)) methodFor[Number(id)] = m;
  });
}

const r2 = n => Math.round(n * 100) / 100;

(async () => {
  const db = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    port: process.env.DB_PORT || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASS || process.env.DB_PASSWORD || '',
    database: DB,
  });

  const [rows] = await db.query(`
    SELECT r.id, r.reservation_number, r.status, r.advance_paid, r.created_at, r.group_id, r.is_group_primary, r.guest_id,
           rm.room_number, CONCAT(g.first_name, ' ', COALESCE(g.last_name, '')) AS guest,
           b.id AS billing_id, b.grand_total, b.paid_amount,
           COALESCE((SELECT SUM(p.amount) FROM payments p
                     WHERE p.billing_id = b.id AND p.payment_type = 'payment'
                       AND (LOWER(COALESCE(p.notes, '')) LIKE '%advance%'
                            OR LOWER(COALESCE(p.notes, '')) LIKE '%group payment split%')), 0) AS recorded
    FROM reservations r
    LEFT JOIN billings b ON b.reservation_id = r.id
    LEFT JOIN rooms rm ON rm.id = r.room_id
    LEFT JOIN guests g ON g.id = r.guest_id
    WHERE r.status <> 'cancelled'
      AND (r.advance_paid > 0 OR r.group_id IN (SELECT group_id FROM (
             SELECT group_id FROM reservations WHERE group_id IS NOT NULL AND advance_paid > 0) gx))
    ORDER BY r.id`);

  // One entry per single booking, one per group (totals summed, primary room carries it)
  const units = [];
  const groups = {};
  for (const r of rows) {
    if (!r.group_id) { if (parseFloat(r.advance_paid) > 0) units.push(r); continue; }
    const g = groups[r.group_id] || (groups[r.group_id] = { advance: 0, recorded: 0, primary: null, first: null });
    g.advance += parseFloat(r.advance_paid) || 0;
    g.recorded += parseFloat(r.recorded) || 0;
    if (r.is_group_primary) g.primary = r;
    if (!g.first || (parseFloat(r.advance_paid) || 0) > 0) g.first = g.first || r;
  }
  Object.entries(groups).forEach(([gid, g]) => {
    const p = g.primary || g.first;
    units.push({ ...p, advance_paid: g.advance, recorded: g.recorded, reservation_number: `${p.reservation_number} (group ${gid})` });
  });
  units.sort((a, b) => a.id - b.id);

  const todo = [], fullyPaid = [];
  for (const r of units) {
    const missing = r2((parseFloat(r.advance_paid) || 0) - (parseFloat(r.recorded) || 0));
    if (missing <= 0) continue;
    const item = { ...r, missing };
    if (!r.billing_id) todo.push(item);
    else if (parseFloat(r.grand_total) > 0 && parseFloat(r.paid_amount) >= parseFloat(r.grand_total)) fullyPaid.push(item);
    else todo.push(item);
  }

  const line = r => `  #${r.id}  ${r.reservation_number}  Room ${r.room_number || '-'}  ${r.guest.trim()}  [${r.status}]  missing ₹${r.missing}  booked ${new Date(r.created_at).toLocaleString('en-IN')}`;

  console.log(`\nDatabase: ${DB}   Mode: ${APPLY ? 'APPLY' : 'DRY RUN (nothing is changed)'}\n`);
  console.log(`Will record as payment (${todo.length}):`);
  todo.forEach(r => console.log(line(r) + `  → ${methodFor[r.id] || 'cash'}${r.billing_id ? '' : '  (new bill)'}`));
  console.log(`\nSkipped — bill already fully paid, check by hand (${fullyPaid.length}):`);
  fullyPaid.forEach(r => console.log(line(r)));

  if (APPLY && todo.length) {
    for (const r of todo) {
      const method = methodFor[r.id] || 'cash';
      if (!r.billing_id) {
        const [ins] = await db.query(
          `INSERT INTO billings (reservation_id, guest_id, invoice_number, subtotal, cgst_amount, sgst_amount,
             grand_total, paid_amount, balance_due, payment_status, created_at, updated_at)
           VALUES (?, ?, ?, 0, 0, 0, 0, 0, 0, 'unpaid', NOW(), NOW())`,
          [r.id, r.guest_id, `INV-${Date.now()}-${r.id}`]
        );
        r.billing_id = ins.insertId;
        r.paid_amount = 0;
        r.grand_total = 0;
      }
      await db.query(
        `INSERT INTO payments (billing_id, amount, payment_type, payment_method, payment_date, notes, created_at, updated_at)
         VALUES (?, ?, 'payment', ?, ?, 'Advance / Deposit (backfilled)', ?, ?)`,
        [r.billing_id, r.missing, method, r.created_at, r.created_at, r.created_at]
      );
      const paid = r2((parseFloat(r.paid_amount) || 0) + r.missing);
      const total = parseFloat(r.grand_total) || 0;
      if (total > 0) {
        const status = paid >= total - 0.01 ? 'paid' : paid > 0 ? 'partial' : 'unpaid';
        await db.query('UPDATE billings SET paid_amount = ?, balance_due = ?, payment_status = ? WHERE id = ?',
          [paid, r2(total - paid), status, r.billing_id]);
      } else {
        await db.query("UPDATE billings SET paid_amount = ?, payment_status = 'partial' WHERE id = ?", [paid, r.billing_id]);
      }
    }
    console.log(`\nDone — ${todo.length} payment(s) recorded.`);
  } else if (!APPLY && todo.length) {
    console.log('\nRun again with --apply to record them.');
  }
  await db.end();
})().catch(e => { console.error(e.message); process.exit(1); });
