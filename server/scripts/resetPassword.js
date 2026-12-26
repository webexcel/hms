/*
 * Reset a user's password when it is forgotten.
 *
 * Usage:  node server/scripts/resetPassword.js                 (list users)
 *         node server/scripts/resetPassword.js <username>      (set a new temporary password)
 *
 * A random temporary password is printed once on this screen. Log in with it and change it
 * from your profile. The user's other logged-in sessions are signed out.
 */

require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { getTenantModels, closeAllConnections } = require('../src/config/connectionManager');

const TENANT_DB = process.env.PUBLIC_TENANT_DB || 'hotel_udhayam';
const username = process.argv[2];

function tempPassword() {
  // Meets the password rules: upper, lower, number, 12+ chars
  const body = crypto.randomBytes(9).toString('base64').replace(/[^a-zA-Z0-9]/g, '');
  return `Hms${body}7a`;
}

async function main() {
  const db = getTenantModels(TENANT_DB);
  const { User, RefreshToken } = db;
  await db.sequelize.authenticate();

  if (!username) {
    const users = await User.findAll({ attributes: ['username', 'role', 'is_active'], order: [['role', 'ASC'], ['username', 'ASC']] });
    console.log(`Users in ${TENANT_DB}:\n`);
    for (const u of users) console.log(`  ${u.username.padEnd(24)} ${u.role.padEnd(14)} ${u.is_active ? '' : '(inactive)'}`);
    console.log('\nRun again with a username:  node server/scripts/resetPassword.js <username>');
    return;
  }

  const user = await User.findOne({ where: { username } });
  if (!user) { console.log(`No user "${username}" in ${TENANT_DB}. Run without a username to list users.`); process.exitCode = 1; return; }

  const pwd = tempPassword();
  user.password_hash = await bcrypt.hash(pwd, 10);
  if (!user.is_active) user.is_active = true;
  await user.save();
  const out = RefreshToken ? await RefreshToken.destroy({ where: { user_id: user.id } }) : 0;

  console.log(`Password reset for ${user.username} (${user.role}).`);
  console.log(`Temporary password:  ${pwd}`);
  console.log(`Signed out ${out} other session(s). Log in and change this password from your profile.`);
}

main()
  .catch((e) => { console.error(e.message); process.exitCode = 1; })
  .finally(() => closeAllConnections && closeAllConnections());
