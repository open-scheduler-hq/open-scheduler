/**
 * A booking's tooltip, shared by the views (M5 spec §2.2): a busy block says its load; a booking its name, the
 * workspace of another workspace's booking, its request and series marks, its times (a day-based type's as the days it
 * includes, M2 spec §10.4), its description and the plugins' lines. A private block says its label and times only.
 */
import { dateFormat } from '@open-scheduler/core';
import { markerLines, workspaceLine } from '../bar';
import { daysText } from '../days';

/** What the tooltip reads of a record (an event of Scheduler's or Calendar's store). */
export interface TipRecord {
  name: string;
  busy: boolean;
  load: unknown;
  kind: unknown;
  workspaceName: unknown;
  status: unknown;
  seriesId: unknown;
  bookingTypeId: unknown;
  startDate: unknown;
  endDate: unknown;
  description: unknown;
}

export interface TipDeps {
  t: (code: string, params?: Record<string, unknown>) => string;
  locale: string;
  encode: (text: string) => string;
  /** Whether the type's bookings read as days here: a day-based type, shown in the workspace's zone. */
  dayBased: (typeId: unknown) => boolean;
  /** The plugins' lines, as HTML (none for a record that isn't one of the workspace's saved bookings). */
  pluginLines: () => string[];
}

/** The tooltip's HTML. */
export function bookingTooltip(record: TipRecord, deps: TipDeps): string {
  const { encode, t } = deps;
  if (record.busy) return encode(t('ui.busy_load', { load: record.load }));
  const when = dateFormat(deps.locale, { dateStyle: 'medium', timeStyle: 'short' });
  const lines = [`<strong>${encode(record.name)}</strong>`];
  if (record.kind === 'other') lines.push(...workspaceLine(record.workspaceName, t, encode));
  lines.push(...markerLines(record.status, record.seriesId, (code) => t(code), encode));
  if (record.startDate instanceof Date && record.endDate instanceof Date) {
    const text = deps.dayBased(record.bookingTypeId)
      ? daysText(record.startDate, record.endDate, deps.locale)
      : when.formatRange(record.startDate, record.endDate);
    lines.push(encode(text));
  }
  const description = record.description;
  if (typeof description === 'string' && description !== '') lines.push(encode(description));
  lines.push(...deps.pluginLines());
  return lines.join('<br>');
}

/** A Bryntum event record as the tooltip reads it. */
export function tipRecord(record: {
  name?: string | null;
  startDate?: unknown;
  endDate?: unknown;
  get(field: string): unknown;
}): TipRecord {
  return {
    name: record.name ?? '',
    busy: record.get('busy') === true,
    load: record.get('load'),
    kind: record.get('kind'),
    workspaceName: record.get('workspaceName'),
    status: record.get('status'),
    seriesId: record.get('seriesId'),
    bookingTypeId: record.get('bookingTypeId'),
    startDate: record.startDate,
    endDate: record.endDate,
    description: record.get('description'),
  };
}
