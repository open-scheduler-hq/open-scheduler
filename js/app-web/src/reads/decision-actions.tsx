/**
 * Approve, decline (with an optional comment) and cancel, for a booking or a series. A refusal shows under the
 * buttons; a 412 (it changed meanwhile) goes to `onStale`.
 */
import type { Problem } from '@open-scheduler/core';
import { useState } from 'react';
import { problemOf } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { ConfirmButton } from '../ui/confirm-button';
import { type Decision, stale } from './decide';

export function DecisionActions(props: {
  canDecide: boolean;
  canCancel: boolean;
  cancelLabel?: string;
  decide(decision: Decision, comment: string): Promise<unknown>;
  onDecided(decision: Decision, result: unknown): void;
  onStale(): void;
}) {
  const { t, translator } = useI18n();
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const act = async (decision: Decision) => {
    setBusy(true);
    setRefusal(null);
    try {
      const result = await props.decide(decision, decision === 'cancel' ? '' : comment);
      setComment('');
      props.onDecided(decision, result);
    } catch (error) {
      const found = problemOf(error);
      if (found.handled) return;
      if (stale(found.problem)) props.onStale();
      else setRefusal(found.problem);
    } finally {
      setBusy(false);
    }
  };
  if (!props.canDecide && !props.canCancel) return null;
  return (
    <div className="decision-actions">
      {props.canDecide && (
        <details className="decision-comment">
          <summary>{t('app.approvals.addComment')}</summary>
          <label className="field">
            <span>{t('app.approvals.comment')}</span>
            <textarea value={comment} maxLength={2000} onChange={(event) => setComment(event.currentTarget.value)} />
          </label>
        </details>
      )}
      <div className="actions">
        {props.canDecide && (
          <>
            <button type="button" className="button primary" disabled={busy} onClick={() => void act('approve')}>
              {t('app.approvals.approve')}
            </button>
            <button type="button" className="button" disabled={busy} onClick={() => void act('decline')}>
              {t('app.approvals.decline')}
            </button>
          </>
        )}
        {props.canCancel && (
          <ConfirmButton
            label={props.cancelLabel ?? t('app.booking.cancel')}
            confirm={t('app.booking.cancelConfirm')}
            disabled={busy}
            onConfirm={() => void act('cancel')}
          />
        )}
      </div>
      {refusal && (
        <p className="notice problem" role="alert">
          {translator.formatProblem(refusal)}
        </p>
      )}
    </div>
  );
}
