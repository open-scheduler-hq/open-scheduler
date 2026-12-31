/**
 * Approve, decline (with an optional comment) and cancel, for a booking or a series. A refusal shows under the
 * buttons; a 412 (it changed meanwhile) goes to `onStale`.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import type { Problem } from '@open-scheduler/core';
import { type ReactNode, useState } from 'react';
import { problemOf } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { Actions } from '../ui/actions';
import { ConfirmButton } from '../ui/confirm-button';
import { TextAreaField } from '../ui/field';
import { Folded } from '../ui/folded';
import { Notice } from '../ui/notice';
import { type Decision, stale } from './decide';

export function DecisionActions(props: {
  canDecide: boolean;
  canCancel: boolean;
  /** While what the person may do is being read again: the buttons stay where they are, and do nothing. */
  waits?: boolean;
  cancelLabel?: string;
  /** One more button, before the one that cancels. */
  change?: ReactNode;
  decide(decision: Decision, comment: string): Promise<unknown>;
  onDecided(decision: Decision, result: unknown): void;
  onStale(): void;
}) {
  const { t, translator } = useI18n();
  const [comment, setComment] = useState('');
  const [sending, setSending] = useState(false);
  const busy = sending || props.waits === true;
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const act = async (decision: Decision) => {
    setSending(true);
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
      setSending(false);
    }
  };
  if (!props.canDecide && !props.canCancel && !props.change) return null;
  return (
    <Box className="decision-actions" sx={{ display: 'grid', gap: 1, mt: 0.5 }}>
      {props.canDecide && <Comment value={comment} onChange={setComment} />}
      <Actions>
        {props.canDecide && (
          <>
            <Button variant="contained" color="primary" disabled={busy} onClick={() => void act('approve')}>
              {t('app.approvals.approve')}
            </Button>
            <Button disabled={busy} onClick={() => void act('decline')}>
              {t('app.approvals.decline')}
            </Button>
          </>
        )}
        {props.change}
        {props.canCancel && (
          <ConfirmButton
            label={props.cancelLabel ?? t('app.booking.cancel')}
            confirm={t('app.booking.cancelConfirm')}
            disabled={busy}
            onConfirm={() => void act('cancel')}
          />
        )}
      </Actions>
      {refusal && <Notice kind="error">{translator.formatProblem(refusal)}</Notice>}
    </Box>
  );
}

/** "Add a comment": folded, as few people write one. */
export function Comment(props: { value: string; onChange(value: string): void }) {
  const { t } = useI18n();
  return (
    <Folded summary={t('app.approvals.addComment')}>
      <Box className="decision-comment" sx={{ maxWidth: '32rem' }}>
        <TextAreaField
          name="comment"
          label={t('app.approvals.comment')}
          rows={2}
          maxLength={2000}
          value={props.value}
          onChange={(event) => props.onChange(event.currentTarget.value)}
        />
      </Box>
    </Folded>
  );
}
