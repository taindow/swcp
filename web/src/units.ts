// Display units: miles and feet throughout. Data files stay metric (km / m).

const KM_PER_MILE = 1.609344;
const M_PER_FOOT = 0.3048;

export const kmToMiles = (km: number) => km / KM_PER_MILE;
export const mToFeet = (m: number) => m / M_PER_FOOT;

const nf = (digits: number) =>
  new Intl.NumberFormat("en-GB", { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** "703" or "12.4": whole miles for big numbers, one decimal for day-sized ones. */
export function miles(km: number, digits = km >= 160 ? 0 : 1): string {
  return nf(digits).format(kmToMiles(km));
}

/** "120,729" */
export function feet(m: number): string {
  return nf(0).format(mToFeet(m));
}

export const UNIT = { distance: "mi", distanceLong: "miles", elevation: "ft", elevationLong: "feet" } as const;
