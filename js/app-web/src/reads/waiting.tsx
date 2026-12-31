/**
 * Approval in stages (M8 spec §3.5), said the same wherever a request is shown or decided: which stage it waits at, and
 * after an approval that wasn't the last, whom it waits for now. A type without stages of its own says nothing more.
 */
import Typography from '@mui/material/Typography';
import { type StagedBooking, type StagedType, waitingFor } from '@open-scheduler/core';
import { useI18n } from '../i18n/provider';

/** "Waiting for: HR (2 of 2)", or nothing. */
export function WaitingStage(props: { item: StagedBooking; type: StagedType | null | undefined }) {
  const { t } = useI18n();
  const waiting = waitingFor(props.item, props.type ?? undefined);
  if (!waiting) return null;
  return (
    <Typography variant="body2" className="decision-waiting" sx={{ color: 'text.secondary' }}>
      {t('app.approvals.waiting', { stage: waiting.label, index: waiting.index, count: waiting.count })}
    </Typography>
  );
}

/** The stage an approval's `answer` leaves the request at, or null once it's decided. */
export function nextStage(answer: unknown, type: StagedType | null | undefined): string | null {
  return waitingFor((answer ?? { status: '' }) as StagedBooking, type ?? undefined)?.label ?? null;
}
