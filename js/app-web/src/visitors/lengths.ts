/** The rules' lengths, ISO 8601 durations as the server sends them, in minutes and in words. */

const MONTHS = /^P(?:(\d+)Y)?(?:(\d+)M)?$/;
const DURATION = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:\d+S)?)?$/;

/** The minutes of a length (`PT4H`, `P14D`), a day as 24 hours; null for none, or one in months. */
export function minutesOf(duration: string | null): number | null {
  const found = duration === null ? null : DURATION.exec(duration);
  if (!found) return null;
  const [weeks = 0, days = 0, hours = 0, minutes = 0] = found.slice(1).map((part) => Number(part ?? 0));
  return ((weeks * 7 + days) * 24 + hours) * 60 + minutes;
}

/** Days, hours and minutes of a length: `PT1500M` is 1, 1 and 0. */
function partsOf(minutes: number): [number, number, number] {
  return [Math.floor(minutes / 1440), Math.floor((minutes % 1440) / 60), minutes % 60];
}

/** The same length in the largest units (`PT240M`: `PT4H`); what isn't one, or is in months, as it is. */
export function tidyLength(duration: string): string {
  const minutes = minutesOf(duration);
  if (!minutes) return duration;
  const [days, hours, rest] = partsOf(minutes);
  const time = `${hours ? `${hours}H` : ''}${rest ? `${rest}M` : ''}`;
  return `P${days ? `${days}D` : ''}${time ? `T${time}` : ''}`;
}

/** In words: "4 hours", "1 day, 12 hours", "6 months"; what can't be said, as it is. */
export function lengthText(duration: string, language: string): string {
  const [, years = 0, months = 0] = MONTHS.exec(duration) ?? [];
  const [days, hours, minutes] = partsOf(minutesOf(duration) ?? 0);
  const units = { year: Number(years), month: Number(months), day: days, hour: hours, minute: minutes };
  const said = Object.entries(units).flatMap(([unit, amount]) =>
    amount ? [new Intl.NumberFormat(language, { style: 'unit', unit, unitDisplay: 'long' }).format(amount)] : [],
  );
  return said.length > 0 ? new Intl.ListFormat(language, { style: 'long', type: 'unit' }).format(said) : duration;
}
