const { getTenantModels } = require('../../../config/connectionManager');
const { deliver } = require('../../whatsapp/messenger');

/**
 * Send one logged WhatsApp message. Job data: { dbName, messageId }.
 * Throws on temporary failures so Bull retries; the last try marks it failed.
 */
module.exports = async function processWhatsappSend(job) {
  const { dbName, messageId } = job.data;
  const db = getTenantModels(dbName);
  const final = job.attemptsMade + 1 >= (job.opts.attempts || 1);
  await deliver(db, messageId, { final });
};
