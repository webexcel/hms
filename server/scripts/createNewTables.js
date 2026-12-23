/**
 * Creates tables added after a deploy (production never alters the schema on start-up).
 * Safe to run again: existing tables are left as they are.
 *
 *   node scripts/createNewTables.js
 */
require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
const { getMasterTenant, getTenantModels, closeAllConnections } = require('../src/config/connectionManager');

const NEW_MODELS = ['OtherReceipt', 'WhatsAppMessage'];

(async () => {
  let failed = false;
  try {
    const tenants = await getMasterTenant().findAll({ where: { is_active: true } });
    for (const t of tenants) {
      const db = getTenantModels(t.db_name);
      for (const name of NEW_MODELS) {
        try {
          await db[name].sync(); // CREATE TABLE IF NOT EXISTS
          console.log(`✓ ${t.db_name}: ${db[name].getTableName()}`);
        } catch (err) {
          failed = true;
          console.error(`✗ ${t.db_name}: ${name} — ${err.message}`);
        }
      }
    }
  } catch (err) {
    failed = true;
    console.error(err.message);
  } finally {
    await closeAllConnections();
    process.exit(failed ? 1 : 0);
  }
})();
