/*
 * Repair stays hit by two bugs (fixed in reservationController):
 *  1. A guest is checked in but the room shows available/reserved — cancelling another
 *     booking for the same room set it available.  → room set back to occupied.
 *  2. A group room was checked in on a bill that only held the advance, so its room
 *     charges were never added.  → room charges added, totals recalculated, and the
 *     group's payment spread across its rooms again.
 *
 * Usage:  node server/scripts/repairInHouseRooms.js            (preview only)
 *         node server/scripts/repairInHouseRooms.js --apply    (make the changes)
 */

require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
const { Op } = require('sequelize');
const { getTenantModels, closeAllConnections } = require('../src/config/connectionManager');
const { createReservationBillingItems, recalculateBillingTotals } = require('../src/utils/billingUtils');
const { rebalanceGroup } = require('../src/utils/groupPayments');

const TENANT_DB = process.env.PUBLIC_TENANT_DB || 'hotel_udhayam';
const APPLY = process.argv.includes('--apply');

async function main() {
  const db = getTenantModels(TENANT_DB);
  const { Reservation, Room, Billing, BillingItem } = db;
  await db.sequelize.authenticate();
  console.log(`${TENANT_DB}: ${APPLY ? 'APPLYING changes' : 'preview only (add --apply to change)'}\n`);

  // 1. Checked-in guests whose room is not marked occupied
  const inHouse = await Reservation.findAll({
    where: { status: 'checked_in' },
    include: [{ model: Room, as: 'room' }],
  });
  for (const r of inHouse) {
    if (r.room && r.room.status !== 'occupied') {
      console.log(`Room ${r.room.room_number}: ${r.room.status} → occupied (guest in: ${r.reservation_number})`);
      if (APPLY) await r.room.update({ status: 'occupied' });
    }
  }

  // 2. Nightly stays (in house or checked out) whose bill has no room charge
  const groups = new Set();
  const stays = await Reservation.findAll({
    where: { status: { [Op.in]: ['checked_in', 'checked_out'] }, booking_type: 'nightly' },
    include: [{ model: Room, as: 'room' }],
  });
  for (const r of stays) {
    const billing = await Billing.findOne({ where: { reservation_id: r.id } });
    if (!billing) continue;
    const hasRoomCharge = await BillingItem.findOne({ where: { billing_id: billing.id, item_type: 'room_charge' } });
    if (hasRoomCharge) continue;
    console.log(`Room ${r.room?.room_number} (${r.reservation_number}, ${r.status}): bill ${billing.invoice_number} has no room charge`
      + ` — total ₹${billing.grand_total}, paid ₹${billing.paid_amount}`);
    if (APPLY) {
      await createReservationBillingItems(BillingItem, billing.id, r, r.room);
      await recalculateBillingTotals(billing, BillingItem);
      await billing.reload();
      console.log(`   → room charges added: total ₹${billing.grand_total}, balance ₹${billing.balance_due}`);
    }
    if (r.group_id) groups.add(r.group_id);
  }

  // Spread each touched group's payment across its rooms
  for (const groupId of groups) {
    if (!APPLY) { console.log(`Group ${groupId}: payment would be re-spread across its rooms`); continue; }
    const result = await rebalanceGroup(db, groupId);
    console.log(`Group ${groupId}: payment re-spread`, JSON.stringify(result?.moves || result || {}));
  }

  console.log('\nDone.');
}

main()
  .catch((err) => { console.error(err); process.exitCode = 1; })
  .finally(() => closeAllConnections());
