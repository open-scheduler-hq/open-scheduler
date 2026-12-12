/**
 * Where a template's workspace is, from the browser (M8 part G plan, decision 4): a template that declares
 * `time_zone` gets the browser's zone, and one that declares `country` the region of the UI's locale when the
 * holiday library knows it. Without either, the template's own defaults stand (Berlin, Germany). A zone the browser
 * can't name (`Etc/Unknown`) is none, and one the server doesn't know (`time.unknown_zone`, older tzdata) is dropped
 * for the template's default (`withoutUnknownZone`).
 */
import type { Problem } from '@open-scheduler/core';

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

/**
 * `values` without the browser's `time_zone` when `problem` says the server doesn't know it, so the template's default
 * stands; null when that's not the refusal (or no zone was sent): nothing to try again.
 */
export function withoutUnknownZone(values: Record<string, string>, problem: Problem): Record<string, string> | null {
  if (!('time_zone' in values)) return null;
  const items = problem.errors ?? [];
  if (problem.code !== 'time.unknown_zone' && !items.some((item) => item.code === 'time.unknown_zone')) return null;
  const { time_zone: _, ...rest } = values;
  return rest;
}
