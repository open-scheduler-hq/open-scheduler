/**
 * Approval in stages (M8 spec §3.5): which stage a request waits at, as its type names the stages, for the views to
 * say "Waiting for: Team lead (1 of 2)". A type without explicit stages has the one implicit stage, which says nothing
 * new: a request of it just waits for approval.
 */

/** A request's stage: its label, and its place among the type's stages (from 1). */
export interface WaitingFor {
  label: string;
  index: number;
  count: number;
}

/** What `waitingFor` reads of a booking or series. */
export interface StagedBooking {
  status?: string | null;
  approval_stage?: string | null;
}

/** What `waitingFor` reads of its type. */
export interface StagedType {
  approval?: string | null;
  approval_stages?: readonly { key: string; label: string }[] | null;
}

/**
 * The stage the booking or series waits at, or null unless it's requested and its type needs approval in explicit
 * stages. A series has no status: it waits while it has a stage (review I5). A key the type no longer has counts as its
 * first stage, as the server reads it.
 */
export function waitingFor(booking: StagedBooking, type: StagedType | undefined): WaitingFor | null {
  const stages = type?.approval_stages ?? [];
  const waits = booking.status == null ? booking.approval_stage != null : booking.status === 'requested';
  if (!waits || type?.approval !== 'required' || stages.length === 0) return null;
  const at = Math.max(
    0,
    stages.findIndex((stage) => stage.key === booking.approval_stage),
  );
  const stage = stages[at];
  return stage ? { label: stage.label, index: at + 1, count: stages.length } : null;
}

/** "Waiting for: Team lead (1 of 2)" in the translator's language; '' for no stage. */
export function waitingText(
  waiting: WaitingFor | null,
  t: (code: string, params?: Record<string, unknown>) => string,
): string {
  return waiting ? t('ui.waiting_for', { stage: waiting.label, index: waiting.index, count: waiting.count }) : '';
}
