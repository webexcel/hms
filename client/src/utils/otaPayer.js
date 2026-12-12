/**
 * Online travel agencies (OTAs) that collect the guest's money and pay the hotel later.
 * For these bookings any remaining balance is owed by the OTA, not the guest:
 * the guest can check out and the bill shows "Yet to pay from <OTA>".
 *
 * Keys are the booking `source` codes used in the app (walk-in form, reservation form,
 * channel manager). Add a line here to support another OTA.
 */
const OTA_PAYERS = {
  agoda:       { name: 'Agoda',       tag: 'AGODA' },
  mmt:         { name: 'MakeMyTrip',  tag: 'MMT' },
  makemytrip:  { name: 'MakeMyTrip',  tag: 'MMT' },
  goibibo:     { name: 'Goibibo',     tag: 'GOIBIBO' },
  booking_com: { name: 'Booking.com', tag: 'BKG' },
  bookingcom:  { name: 'Booking.com', tag: 'BKG' },
  expedia:     { name: 'Expedia',     tag: 'EXPEDIA' },
  airbnb:      { name: 'Airbnb',      tag: 'AIRBNB' },
  hotelmania:  { name: 'Hotel Mania', tag: 'H.MANIA' },
  ota_other:   { name: 'OTA',         tag: 'OTA' },
  ota:         { name: 'OTA',         tag: 'OTA' },
};

const lookup = (source) => {
  if (!source) return null;
  const key = String(source).trim().toLowerCase().replace(/[\s.-]+/g, '_');
  return OTA_PAYERS[key] || OTA_PAYERS[key.replace(/_/g, '')] || null;
};

/** True if the booking source is an OTA (whether prepaid or pay-at-hotel). */
export function isOtaSource(source) {
  return !!lookup(source);
}

/** OTA name for display (e.g. 'MakeMyTrip'), regardless of payment mode. */
export function getOtaName(source) {
  return lookup(source)?.name || null;
}

/**
 * OTA name if this booking's balance is paid by the OTA, else null.
 * `otaPayment` is the booking's ota_payment: 'pay_at_hotel' means the guest pays at the desk,
 * so nothing is owed by the OTA. 'prepaid' or not set (older bookings) → paid by the OTA.
 */
export function getOtaPayer(source, otaPayment) {
  if (otaPayment === 'pay_at_hotel') return null;
  return lookup(source)?.name || null;
}

/** Short tag for compact badges (e.g. 'MMT', 'BKG'). */
export function getOtaTag(source) {
  return lookup(source)?.tag || null;
}

export const OTA_PAYMENT_OPTIONS = [
  { value: 'prepaid', label: 'Prepaid by OTA' },
  { value: 'pay_at_hotel', label: 'Pay at hotel' },
];
