/**
 * An assistant's proposals: an MCP client proposes, the person opens the link, the workspace's
 * page shows it, and only the person saves. A booking proposal opens the booking form with its draft (the workspace's
 * page does that); a cancel proposal opens `CancelProposal`. None of it needs the AI to book: MCP needs no key.
 */
import type { Problem } from '@open-scheduler/core';
import { useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import type { AiProposalOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { Dialog } from '../ui/dialog';
import { When } from '../ui/when';

/** The proposal `id` names, or nothing without one; a 404 comes back as the read's problem. */
export function useProposal(id: string | null) {
  const { ai } = useClients();
  return useApi<AiProposalOut | null>(
    (signal) =>
      id
        ? unwrap(ai.GET('/v1/plugins/ai/proposals/{proposal_id}', { params: { path: { proposal_id: id } }, signal }))
        : Promise.resolve(null),
    [ai, id],
  );
}

/** Deletes a proposal; one already gone is fine. */
export function useDiscard() {
  const { ai } = useClients();
  return async (id: string) => {
    try {
      await ai.DELETE('/v1/plugins/ai/proposals/{proposal_id}', { params: { path: { proposal_id: id } } });
    } catch {
      // gone already, or the connection said why: the proposal ends in seven days either way
    }
  };
}

/**
 * A proposal to cancel one of the person's bookings: what it is, "Cancel booking" and "Keep it" (both end the
 * proposal), or, when the booking is gone, "Discard". Escape only closes (`onClose`), so the proposal stays.
 */
export function CancelProposal(props: {
  proposal: AiProposalOut;
  onDone(message: string | null): void;
  onClose(): void;
}) {
  const { t, translator } = useI18n();
  const { library } = useClients();
  const discard = useDiscard();
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const { booking } = props.proposal;
  const end = async (message: string | null) => {
    await discard(props.proposal.id);
    props.onDone(message);
  };
  const cancel = async () => {
    if (!booking) return;
    setBusy(true);
    setRefusal(null);
    try {
      await unwrap(library.POST('/v1/bookings/{booking_id}/cancel', { params: { path: { booking_id: booking.id } } }));
      await end(t('app.proposal.cancelled'));
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
      setBusy(false);
    }
  };
  return (
    <Dialog title={t('app.proposal.cancelTitle')} onClose={props.onClose} className="proposal-dialog">
      {booking ? (
        <>
          <p>{t('app.proposal.cancelIntro')}</p>
          <p className="proposal-booking">
            <strong>
              {t('app.proposal.summary', {
                label: booking.label,
                who: booking.resources.map((resource) => resource.name).join(', '),
              })}
            </strong>{' '}
            <When start={booking.start} end={booking.end} />
          </p>
          {refusal && (
            <p className="notice problem" role="alert">
              {translator.formatProblem(refusal)}
            </p>
          )}
          <div className="form-actions">
            <button type="button" className="button danger" disabled={busy} onClick={() => void cancel()}>
              {t('app.booking.cancel')}
            </button>
            <button type="button" className="button" disabled={busy} onClick={() => void end(null)}>
              {t('app.proposal.keep')}
            </button>
          </div>
        </>
      ) : (
        <>
          <p>{t('app.proposal.bookingGone')}</p>
          <div className="form-actions">
            <button type="button" className="button" onClick={() => void end(null)}>
              {t('app.proposal.discard')}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}
