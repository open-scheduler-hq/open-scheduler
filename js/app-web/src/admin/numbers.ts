/**
 * A quota's numbers and days as the admin screens show them (part H2 plan, Global Constraints): amounts in the UI's
 * locale with up to four decimals, and a `YYYY-MM-DD` day as a date, the same in every zone.
 */
export function formatAmount(value: number, tag: string): string {
  return new Intl.NumberFormat(tag, { maximumFractionDigits: 4 }).format(value);
}

export function formatDay(day: string, tag: string): string {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
  return new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeZone: 'UTC' }).format(
    new Date(Date.UTC(year, month - 1, date)),
  );
}
