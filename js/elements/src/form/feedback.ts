/**
 * What the form says about a check's or a save's answer (M5 spec §4.5): each refusal in the user's language, under the
 * custom field it's about or above the buttons; the conflicts, with the other bookings the user may see; the warnings;
 * and what the booking uses of each quota, with what it leaves when the user may see that.
 */
import type {
  EditResult,
  Problem,
  Quota,
  RejectedOccurrence,
  SeriesResult,
  Timeline,
  Translator,
  Usage,
} from '@open-scheduler/core';

export interface FeedbackLine {
  readonly tone: 'error' | 'warning' | 'info';
  readonly text: string;
  /** The custom field the line is about (a refusal at `fields.<key>`): it shows under that field. */
  readonly field?: string;
}

export interface FeedbackContext {
  readonly translator: Translator;
  /** The workspace's read: the names of resources, people and bookings. */
  readonly read: Timeline;
  /** The workspace's quotas by id, for the usage lines' names and units. */
  readonly quotas: ReadonlyMap<string, Quota>;
}

/** The codes whose 409 carries `conflicts`, each a time a resource is over its capacity (M2 spec §4). */
const CAPACITY_CODES = new Set(['booking.conflict', 'booking.over_capacity']);

interface ConflictItem {
  resource_id?: unknown;
  start?: unknown;
  end?: unknown;
  booking_ids?: unknown;
}

/**
 * Whether "Save anyway" would lift a refusal (spec §3.4): a 422 every item of which is overridable; for a series'
 * `series.rejected`, every refused occurrence such a 422.
 */
export function allOverridable(problem: Problem | undefined): boolean {
  const lifted = (errors: readonly { overridable?: boolean }[] | null | undefined) =>
    (errors ?? []).length > 0 && (errors ?? []).every((item) => item.overridable === true);
  if (problem?.code === 'series.rejected') {
    const occurrences = problem.occurrences ?? [];
    return occurrences.length > 0 && occurrences.every((occurrence) => lifted(occurrence.problem.errors));
  }
  return lifted(problem?.errors);
}

/** Each line once: two resources that break the same rule have the same said of them. */
function once(lines: readonly FeedbackLine[]): FeedbackLine[] {
  const said = new Set<string>();
  return lines.filter(({ field, text }) => {
    const line = `${field ?? ''}\n${text}`;
    return !said.has(line) && said.add(line);
  });
}

/** The lines for an answer; none before one comes. */
export function feedbackLines(result: EditResult | undefined, context: FeedbackContext): FeedbackLine[] {
  if (!result) return [];
  if (!result.ok) return problemLines(result.problem, context);
  const { translator } = context;
  const lines = once(
    result.warnings.map((warning) => ({ tone: 'warning', text: translator.t(warning.code, warning.params ?? {}) })),
  );
  for (const usage of result.booking.usage ?? []) {
    const line = usageLine(usage, context);
    if (line) lines.push(line);
  }
  return lines;
}

export interface SeriesFeedbackContext extends FeedbackContext {
  /**
   * For a type of whole or half days: a translator in the zone the days are picked in (the series'), which names each
   * date without a time. A day at midnight in Berlin is the day before in New York.
   */
  readonly dayTranslator?: Translator;
  /** A stored series' check of a change to its template: the dates it lists are changed, not made (a PATCH). */
  readonly changes?: boolean;
}

/** How many dates a line names before it says how many more. */
const SHOWN_DATES = 12;

/**
 * The lines for a series check's or save's answer (M5 spec §7.2): the dates it makes (or changes), each skipped date
 * with its reason, each occurrence's warnings once; after a `series.rejected`, each refused date with its reason; any
 * other refusal as for a booking.
 */
export function seriesLines(result: SeriesResult | undefined, context: SeriesFeedbackContext): FeedbackLine[] {
  if (!result) return [];
  const { translator } = context;
  const { dayTranslator } = context;
  const when = (start: string) =>
    dayTranslator ? dayTranslator.t('ui.form.series_day', { start }) : translator.t('ui.form.series_date', { start });
  const more = (count: number) => translator.t('ui.form.series_more', { count });
  const each = (occurrences: readonly RejectedOccurrence[], code: string): string[] => {
    const texts = occurrences
      .slice(0, SHOWN_DATES)
      .map((occurrence) =>
        translator.t(code, { date: when(occurrence.start), reason: reason(occurrence, translator) }),
      );
    return occurrences.length > SHOWN_DATES ? [...texts, more(occurrences.length - SHOWN_DATES)] : texts;
  };
  if (!result.ok) {
    const { problem } = result;
    if (problem.code !== 'series.rejected') return problemLines(problem, context);
    const refused = each(problem.occurrences ?? [], 'ui.form.series_rejected');
    return [translator.formatProblem(problem), ...refused].map((text) => ({ tone: 'error', text }));
  }
  const { bookings, skipped } = result.series;
  const dates = bookings.slice(0, SHOWN_DATES).map((booking) => when(booking.start));
  if (bookings.length > SHOWN_DATES) dates.push(more(bookings.length - SHOWN_DATES));
  const lines: FeedbackLine[] = [
    {
      tone: 'info',
      text: translator.t(context.changes ? 'ui.form.series_changes' : 'ui.form.series_dates', {
        count: bookings.length,
        dates,
      }),
    },
  ];
  for (const text of each(skipped, 'ui.form.series_skipped')) lines.push({ tone: 'warning', text });
  const warned = new Set<string>();
  for (const booking of bookings) {
    for (const warning of booking.warnings ?? []) {
      const text = translator.t(warning.code, warning.params ?? {});
      if (warned.has(text)) continue;
      warned.add(text);
      lines.push({ tone: 'warning', text });
    }
  }
  return lines;
}

/** Why an occurrence was refused, in one line: its rule items, else its problem. */
function reason(occurrence: RejectedOccurrence, translator: Translator): string {
  const { problem } = occurrence;
  if (problem.errors?.length) {
    return problem.errors.map((item) => translator.t(item.code, item.params ?? {}, item.path ?? [])).join(' ');
  }
  return translator.t(problem.code, problem.params ?? {});
}

function problemLines(problem: Problem, context: FeedbackContext): FeedbackLine[] {
  const { translator } = context;
  if (problem.errors?.length) {
    const lines = problem.errors.map((item): FeedbackLine => {
      const path = item.path ?? [];
      const text = translator.t(item.code, item.params ?? {}, path);
      const field = path.length === 2 && path[0] === 'fields' ? String(path[1]) : undefined;
      return field === undefined ? { tone: 'error', text } : { tone: 'error', field, text };
    });
    return once(lines);
  }
  const lines: FeedbackLine[] = [{ tone: 'error', text: translator.formatProblem(problem) }];
  if (!CAPACITY_CODES.has(problem.code)) return lines;
  const conflicts = (problem.conflicts ?? []) as ConflictItem[];
  const items = conflicts.map((conflict) => conflictLine(conflict, context));
  // One conflict whose bookings the user can't name says no more than the first line.
  if (items.length > 1 || items.some((item) => item.named)) {
    for (const item of items) lines.push({ tone: 'error', text: item.text });
  }
  return lines;
}

function conflictLine(conflict: ConflictItem, context: FeedbackContext): { text: string; named: boolean } {
  const { read, translator } = context;
  const resource = read.resources.find((r) => r.id === conflict.resource_id);
  const ids = Array.isArray(conflict.booking_ids) ? conflict.booking_ids : [];
  const names = ids.flatMap((id) => {
    const booking = read.bookings.find((b) => b.id === id);
    if (!booking) return [];
    const type = read.booking_types.find((t) => t.id === booking.booking_type_id);
    const name = booking.description || type?.name;
    return name ? [name] : [];
  });
  const text = translator.t('ui.form.conflict_item', {
    resource_name: resource?.name ?? String(conflict.resource_id ?? ''),
    start: conflict.start,
    end: conflict.end,
    bookings: names,
  });
  return { text, named: names.length > 0 };
}

/** "Uses 3 days of Annual leave for Ana (…): 12 days left after this booking"; none for a quota the form can't name. */
function usageLine(usage: Usage, context: FeedbackContext): FeedbackLine | undefined {
  const quota = context.quotas.get(usage.quota_id);
  if (!quota) return undefined;
  const whose =
    quota.per === 'group'
      ? { group_name: usage.subject_name ?? usage.subject }
      : { resource_name: subjectName(usage.subject, context.read) };
  return {
    tone: 'info',
    text: context.translator.t('ui.form.uses', {
      name: quota.name,
      unit: quota.unit,
      amount: usage.amount,
      remaining: usage.remaining,
      period_start: usage.period_start,
      period_end: usage.period_end,
      ...whose,
    }),
  };
}

/** A quota's subject by name: a resource's id, or a user's, as the workspace's resources name them (M2 spec §6.1). */
function subjectName(subject: string, read: Timeline): string | undefined {
  if (subject === '') return undefined;
  const resource = read.resources.find((r) => r.id === subject) ?? read.resources.find((r) => r.user_id === subject);
  return resource?.name ?? subject;
}
