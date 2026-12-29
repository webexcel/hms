/**
 * Automatic answers to common questions guests type. Kept narrow on purpose: only short
 * messages, and never when it sounds like a problem. The message always stays unread, so
 * reception still sees it.
 */
const { getDueCheckout, STAY_POLICY_TEXT } = require('../../utils/stayTimes');

const MAX_LENGTH = 90; // a long message needs a person
const NEEDS_A_PERSON = /\b(cancel\w*|refund\w*|complain\w*|problem|issue|not working|broken|dirty|urgent|emergency|wrong|change|modify|lost)\b/;

const TOPICS = [
  ['checkout', /\b(check ?out|checking out|extend|one more (day|night)|vacate)\b/],
  ['checkin', /\b(check ?in|checking in|early arrival|arrival time)\b/],
  ['location', /\b(address|location|directions?|google map|map|how to reach|how to come|where is (the|your) hotel|where are you)\b/],
  ['facilities', /\b(parking|wi ?fi|internet)\b/],
  ['booking', /\b(book|booking|reserve|reservation|tariff|price|prices|rate|rates|rent|room cost|rooms? available|availability|need (a |\d+ )?rooms?)\b/],
];

const MENU_HINT = 'For more options, send "menu".';
const BOOKING_DETAILS = 'To book a room, please tell us your check-in and check-out dates, the number of guests and the number of rooms. Reception will reply here with availability and rates.';

/** Topics this message asks about, or an empty list. */
function topicsIn(m) {
  if (m.type !== 'text') return [];
  const text = String(m.text?.body || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!text || text.length > MAX_LENGTH || NEEDS_A_PERSON.test(text)) return [];
  return TOPICS.filter(([, re]) => re.test(text)).map(([topic]) => topic);
}

/** "29 Dec, 10:15 PM", hotel (India) time whatever the server's clock is set to. */
function formatDue(date) {
  if (!date) return null;
  const d = new Date(date);
  const part = (o) => d.toLocaleString('en-US', { timeZone: 'Asia/Kolkata', ...o });
  return `${part({ day: 'numeric' })} ${part({ month: 'short' })}, ${part({ hour: 'numeric', minute: '2-digit', hour12: true })}`;
}

function checkoutAnswer(stays) {
  const due = stays.map(s => ({ room: s.room?.room_number, at: formatDue(getDueCheckout(s)?.toDate()) })).filter(x => x.room && x.at);
  if (!due.length) return `${STAY_POLICY_TEXT} For example, if you check in at 10 PM for one night, check-out is by 10 PM the next day.`;
  return [
    ...due.map(x => `Check-out for Room ${x.room} is by ${x.at}.`),
    'Please settle your bill at the front desk before you leave. If you would like to stay longer, tell us here and reception will confirm.',
  ].join('\n');
}

/** The answer text, or null when nothing here fits. `stays` are this guest's checked-in reservations. */
function answerFor(m, stays) {
  const topics = topicsIn(m);
  const parts = [];
  if (topics.includes('checkout')) parts.push(checkoutAnswer(stays));
  if (topics.includes('checkin') && !stays.length) {
    parts.push(`You can check in at any time, day or night.${topics.includes('checkout') ? '' : ` ${STAY_POLICY_TEXT}`} Please bring a valid photo ID.`);
  }
  if (topics.includes('location')) {
    parts.push('Hotel Udhayam International\nTravellers Bungalow Road, Thiruchendur, Tamil Nadu 628215\nAbout 10 minutes\' walk from the Murugan Temple.\n\nMap: https://maps.google.com/?q=8.4998186,78.1244981');
  }
  if (topics.includes('facilities')) parts.push('Wi-Fi and car parking are free for our guests. Reception will help you with both.');
  // Someone already staying who writes "price" or "booking" means something else
  if (!stays.length && (topics.includes('booking') || (topics.includes('checkin') && parts.length))) parts.push(BOOKING_DETAILS);
  return parts.length ? [...parts, MENU_HINT].join('\n\n') : null;
}

module.exports = { answerFor, topicsIn, formatDue };
