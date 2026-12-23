/**
 * A booking's handover on its page: its state ("Checked out … by Carol", "Returned …",
 * overdue), and "Check out" / "Return" as `include=allowed` says, with an optional comment and, before the booking's
 * end, "release" (end it at the return). The server still decides: a refusal shows, a 412 goes to `onStale`.
 */
import type { Problem } from '@open-scheduler/core';
import { type ApiClient, type Booking, handoverOffered } from '@open-scheduler/core';
import { useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { stale } from './decide';

export type HandoverAction = 'check_out' | 'return';

/** Sends a check-out or a return with the version the page shows; the body only when it has something. */
export function handOver(
  library: ApiClient,
  booking: Booking,
  action: HandoverAction,
  body: { comment?: string; release?: boolean },
): Promise<Booking> {
  const comment = body.comment?.trim();
  const sent = { ...(comment ? { comment } : {}), ...(action === 'return' && body.release ? { release: true } : {}) };
  const options = {
    params: { path: { booking_id: booking.id }, header: { 'If-Match': `"${booking.version}"` } },
    ...(Object.keys(sent).length > 0 ? { body: sent } : {}),
  };
  const call =
    action === 'check_out'
      ? library.POST('/v1/bookings/{booking_id}/check-out', options)
      : library.POST('/v1/bookings/{booking_id}/return', options);
  return unwrap(call) as Promise<Booking>;
}

export function HandoverState(props: { booking: Booking; who(id: string | null | undefined): string }) {
  const { t, tag, zone } = useI18n();
  const { booking } = props;
  const when = (at: string) =>
    new Intl.DateTimeFormat(tag, { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(at));
  if (booking.returned_at) {
    return (
      <p className="handover-state">
        {t('app.handover.returned', { when: when(booking.returned_at), who: props.who(booking.returned_by) })}
      </p>
    );
  }
  if (!booking.checked_out_at) return null;
  return (
    <>
      <p className="handover-state">
        {t('app.handover.checkedOut', { when: when(booking.checked_out_at), who: props.who(booking.checked_out_by) })}
      </p>
      {booking.overdue && (
        <p className="notice handover-overdue">{t('app.handover.overdue', { when: when(booking.end) })}</p>
      )}
    </>
  );
}

export function HandoverActions(props: {
  library: ApiClient;
  booking: Booking;
  allowed: readonly string[] | null;
  onDone(result: Booking): void;
  onStale(): void;
}) {
  const { t, translator } = useI18n();
  const [comment, setComment] = useState('');
  const [release, setRelease] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const { booking } = props;
  // Check out from a day before the start, by this page's clock; the server still decides.
  const can = (action: HandoverAction) =>
    props.allowed?.includes(action) === true && handoverOffered(action, booking.start, new Date());
  const action: HandoverAction | null = can('check_out') ? 'check_out' : can('return') ? 'return' : null;
  if (!action) return null;
  // Release ends the booking early: only before its end (M8 spec §5.1), so never for a loan the read calls overdue.
  const releasable = action === 'return' && !booking.overdue && new Date(booking.end).getTime() > Date.now();
  const act = async () => {
    setBusy(true);
    setRefusal(null);
    try {
      const result = await handOver(props.library, booking, action, { comment, release: releasable && release });
      setComment('');
      setRelease(false);
      props.onDone(result);
    } catch (error) {
      const found = problemOf(error);
      if (found.handled) return;
      if (stale(found.problem)) props.onStale();
      else setRefusal(found.problem);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="decision-actions handover-actions">
      <details className="decision-comment">
        <summary>{t('app.approvals.addComment')}</summary>
        <label className="field">
          <span>{t('app.approvals.comment')}</span>
          <textarea value={comment} maxLength={2000} onChange={(event) => setComment(event.currentTarget.value)} />
        </label>
      </details>
      {releasable && (
        <div className="field checkbox-field">
          <label>
            <input type="checkbox" checked={release} onChange={(event) => setRelease(event.currentTarget.checked)} />{' '}
            {t('app.handover.release')}
          </label>
        </div>
      )}
      <div className="actions">
        <button type="button" className="button primary" disabled={busy} onClick={() => void act()}>
          {t(action === 'check_out' ? 'app.handover.checkOut' : 'app.handover.return')}
        </button>
      </div>
      {refusal && (
        <p className="notice problem" role="alert">
          {translator.formatProblem(refusal)}
        </p>
      )}
    </div>
  );
}
