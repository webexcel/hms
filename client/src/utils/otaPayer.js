/**
 * Booking channels that collect the guest's money themselves and pay the hotel later.
 * For these, any remaining balance is owed by the channel, not the guest:
 * the guest can check out and the bill shows "Yet to pay from <channel>".
 * Add more channels here if needed, e.g. expedia: 'Expedia'.
 */
const CHANNEL_PAYERS = {
  agoda: 'Agoda',
};

/** Returns the channel name (e.g. 'Agoda') if this booking's balance is paid by the channel. */
export function getOtaPayer(source) {
  if (!source) return null;
  const s = String(source).toLowerCase();
  const key = Object.keys(CHANNEL_PAYERS).find((k) => s.includes(k));
  return key ? CHANNEL_PAYERS[key] : null;
}
