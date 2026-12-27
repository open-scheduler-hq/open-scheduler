/**
 * A booking's tooltip, shared by the views (M5 spec §2.2): a busy block says its load; a booking its name, whose it is
 * where the view doesn't say it, the workspace of another workspace's booking, its request and series marks, its times (a day-based type's as the days it
 * includes, M2 spec §10.4), its description and the plugins' lines. A private block says its label and times only.
 */
import { dateFormat, type StagedType, waitingFor, waitingText } from '@open-scheduler/core';
import { markerLines, workspaceLine } from '../bar';
import { daysText, isWholeDays } from '../days';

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
  /** The stage a request waits at (M8 spec §3.5). */
  approvalStage: unknown;
  /** Not yet firm (M8 spec §7.1). */
  tentative?: unknown;
}

export interface TipDeps {
  t: (code: string, params?: Record<string, unknown>) => string;
  locale: string;
  encode: (text: string) => string;
  /** Whether the type's bookings read as days here (`dayBased`); undefined for a type the view doesn't know. */
  dayBased: (typeId: unknown) => boolean | undefined;
  /** The plugins' lines, as HTML (none for a record that isn't one of the workspace's saved bookings). */
  pluginLines: () => string[];
  /** The resources a booking is on, where the view doesn't say them (the timeline's rows do). */
  whose?: string;
  /** The booking type of an id, for the stage a request waits at; without it a request just waits for approval. */
  typeOf?: (typeId: unknown) => StagedType | undefined;
}

/**
 * Whether a type's bookings read as days: a type of days or half days, shown in the workspace's zone. Undefined there
 * without its `granularity`: another workspace's booking, or a private one, reads as days when it is whole days.
 */
export function dayBased(granularity: string | undefined, workspaceZone: boolean): boolean | undefined {
  if (!workspaceZone) return false;
  return granularity === undefined ? undefined : granularity === 'day' || granularity === 'half_day';
}

/** The tooltip's HTML. */
export function bookingTooltip(record: TipRecord, deps: TipDeps): string {
  const { encode, t } = deps;
  if (record.busy) return encode(t('ui.busy_load', { load: record.load }));
  const when = dateFormat(deps.locale, { dateStyle: 'medium', timeStyle: 'short' });
  const lines = [`<strong>${encode(record.name)}</strong>`];
  if (deps.whose) lines.push(encode(deps.whose));
  if (record.kind === 'other') lines.push(...workspaceLine(record.workspaceName, t, encode));
  const stage = typeof record.approvalStage === 'string' ? record.approvalStage : null;
  const status = typeof record.status === 'string' ? record.status : null;
  const waiting = waitingFor({ status, approval_stage: stage }, deps.typeOf?.(record.bookingTypeId));
  const marks = markerLines(
    record.status,
    record.seriesId,
    (code) => t(code),
    encode,
    waitingText(waiting, t),
    record.tentative,
  );
  lines.push(...marks);
  if (record.startDate instanceof Date && record.endDate instanceof Date) {
    const inDays = deps.dayBased(record.bookingTypeId) ?? isWholeDays(record.startDate, record.endDate);
    const text = inDays
      ? daysText(record.startDate, record.endDate, deps.locale)
      : when.formatRange(record.startDate, record.endDate);
    lines.push(encode(text));
  }
  const description = record.description;
  if (typeof description === 'string' && description !== '') lines.push(encode(description));
  lines.push(...deps.pluginLines());
  return lines.join('<br>');
}

/**
 * "Waiting for: Team lead (1 of 2)" for a record of a request at one of its type's stages (M8 spec §3.5), else '':
 * what the menus show first.
 */
export function recordWaiting(
  record: { get(field: string): unknown },
  typeOf: (typeId: unknown) => StagedType | undefined,
  t: (code: string, params?: Record<string, unknown>) => string,
): string {
  const status = record.get('status');
  const stage = record.get('approvalStage');
  const booking = {
    status: typeof status === 'string' ? status : null,
    approval_stage: typeof stage === 'string' ? stage : null,
  };
  return waitingText(waitingFor(booking, typeOf(record.get('bookingTypeId'))), t);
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
    approvalStage: record.get('approvalStage'),
    tentative: record.get('tentative'),
  };
}
