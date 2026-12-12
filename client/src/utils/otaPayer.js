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

/** OTA name (e.g. 'Agoda', 'MakeMyTrip') if this booking's balance is paid by the OTA, else null. */
export function getOtaPayer(source) {
  return lookup(source)?.name || null;
}

/** Short tag for compact badges (e.g. 'MMT', 'BKG'). */
export function getOtaTag(source) {
  return lookup(source)?.tag || null;
}
