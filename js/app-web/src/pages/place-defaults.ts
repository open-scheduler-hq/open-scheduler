/**
 * Where a template's workspace is, from the browser: a template that declares
 * `time_zone` gets the browser's zone, and one that declares `country` the region of the UI's locale when the
 * holiday library knows it. Without either, the template's own defaults stand (Berlin, Germany). A zone the browser
 * can't name (`Etc/Unknown`) is none.
 */

/** What some browsers answer when they can't tell their zone. */
const UNKNOWN_ZONE = 'Etc/Unknown';

/** The browser's IANA zone, or null. */
export function browserZone(): string | null {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return zone && zone !== UNKNOWN_ZONE ? zone : null;
  } catch {
    return null;
  }
}

/** The region of `tag`, or the one its language most likely means (`de` → DE, `en` → US), or null. */
export function localeRegion(tag: string): string | null {
  try {
    return new Intl.Locale(tag).maximize().region ?? null;
  } catch {
    return null;
  }
}

/** Büsingen, a German village inside Switzerland, whose clocks are Berlin's: else Germany would have two zones. */
const EXCLAVE = 'Europe/Busingen';

/** The time zone of a country that has one, or null: it has several, none is chosen, or this browser can't say. */
export function zoneOfCountry(code: string): string | null {
  try {
    const locale = new Intl.Locale(`und-${code}`) as Intl.Locale & { getTimeZones?(): string[] | undefined };
    const zones = (locale.getTimeZones?.() ?? []).filter((zone) => zone !== EXCLAVE);
    return zones.length === 1 ? (zones[0] ?? null) : null;
  } catch {
    return null;
  }
}

export interface Place {
  zone: string | null;
  region: string | null;
  /** The countries the holiday library knows, by code. */
  countries: ReadonlySet<string>;
}

/** The place values for the parameters `keys` a template declares. */
export function placeValues(keys: readonly string[], place: Place): Record<string, string> {
  const values: Record<string, string> = {};
  if (keys.includes('time_zone') && place.zone) values.time_zone = place.zone;
  if (keys.includes('country') && place.region && place.countries.has(place.region)) values.country = place.region;
  return values;
}
