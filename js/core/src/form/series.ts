/**
 * A booking that repeats, in the form (M5 spec §7.2, §7.3): the series' input from the draft and the repeat choice,
 * the draft of a stored series, and the patch of what changed. A series' template has a booking's parts, so the
 * booking's helpers build them; a series has no type change and no status of its own.
 */
import type { SeriesInput, SeriesPatch } from '../api/types';
import { changedPatch, createInput, type Draft, storedDraft, type Template } from './draft';
import { type Repeat, ruleText, sameRepeat } from './repeat';

/** What a write does about occurrences that are refused: `fail` saves nothing, `skip` leaves them out. */
export type OnConflict = 'fail' | 'skip';

/** The body of `POST /v1/series`: the booking's input, the rule and `on_conflict`; the zone is the workspace's. */
export function seriesInput(
  draft: Draft,
  repeat: Repeat,
  onConflict: OnConflict,
  hidden: ReadonlySet<string> = new Set(),
): SeriesInput {
  const rule = ruleText(repeat);
  if (rule === null) throw new Error('A series needs a repeat rule');
  return { ...createInput(draft, hidden), rule, on_conflict: onConflict };
}

/** The draft of a stored series: its template, with the first occurrence's times. */
export function storedSeriesDraft(series: Template): Draft {
  return storedDraft(series);
}

/**
 * The body of `PATCH /v1/series/{id}`: only what differs from `stored`, and `on_conflict`. The rule goes only when the
 * choice gives another rule than `storedRepeat` (a rule the form can't show, unedited, stays as it is); a type and a
 * status never go (M5 spec §7.3).
 */
export function seriesPatch(
  draft: Draft,
  repeat: Repeat,
  stored: Template,
  storedRepeat: Repeat,
  onConflict: OnConflict,
  hidden: ReadonlySet<string> = new Set(),
): SeriesPatch {
  const { booking_type_id: _type, status: _status, ...changed } = changedPatch(draft, stored, hidden);
  const rule = ruleText(repeat);
  const ruleChanged = rule !== null && !sameRepeat(repeat, storedRepeat);
  return { ...changed, ...(ruleChanged ? { rule } : {}), on_conflict: onConflict };
}

/** Whether a patch changes the schedule, which ends the series and starts a new one (M2 spec §7.4). */
export function changesSchedule(patch: SeriesPatch): boolean {
  return (['rule', 'start', 'end', 'time_zone'] as const).some(
    (key) => patch[key] !== undefined && patch[key] !== null,
  );
}
