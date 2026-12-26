/**
 * Cancelling a booking that repeats: which ones, only this one or all that are still to come. The second is there when
 * the server lets the person cancel the series; it cancels every one that hasn't started, those before this one too.
 * When somebody else changed it meanwhile, what it asks about is no longer so: the page around reads it again.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import type { ApiClient, Booking, Problem } from '@open-scheduler/core';
import { type ReactNode, useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { Actions } from '../ui/actions';
import { Dialog } from '../ui/dialog';
import { Notice } from '../ui/notice';
import { decideBooking, decideSeries, stale } from './decide';
import { ruleInWords } from './rule';

const readSeries = (library: ApiClient, id: string, signal: AbortSignal) =>
  unwrap(
    library.GET('/v1/series/{series_id}', {
      params: { path: { series_id: id }, query: { include: 'allowed' } },
      signal,
    }),
  );

export function CancelRepeated(props: {
  booking: Booking;
  /** Its series. */
  series: string;
  /** What is booked, and when, as the page around says them. */
  title: string;
  when: ReactNode;
  /** This one is cancelled: as it's now. */
  onOne(booking: Booking): void;
  onAll(): void;
  onStale(): void;
  onClose(): void;
}) {
  const { t, translator } = useI18n();
  const { library } = useClients();
  const { booking } = props;
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const read = useApi((signal) => readSeries(library, props.series, signal), [library, props.series]);
  const series = read.data;
  const act = async (send: () => Promise<void>) => {
    setBusy(true);
    setRefusal(null);
    try {
      await send();
    } catch (error) {
      const found = problemOf(error);
      if (stale(found.problem)) return props.onStale();
      if (!found.handled) setRefusal(found.problem);
      setBusy(false);
    }
  };
  const one = () => act(async () => props.onOne(await decideBooking(library, booking.id, 'cancel', booking.version)));
  const all = (version: number) =>
    act(async () => {
      await decideSeries(library, props.series, 'cancel', version);
      props.onAll();
    });
  return (
    <Dialog title={t('app.booking.cancel')} onClose={props.onClose}>
      <Box sx={{ display: 'grid', gap: 2 }}>
        <div>
          <Typography variant="subtitle1" component="p" sx={{ overflowWrap: 'anywhere' }}>
            {props.title}
          </Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            {props.when}
          </Typography>
          {series && (
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              {ruleInWords(series.rule, series.start, series.time_zone, translator)}
            </Typography>
          )}
        </div>
        <Typography>{t('app.my.cancelWhich')}</Typography>
        {refusal && <Notice kind="error">{translator.formatProblem(refusal)}</Notice>}
        <Actions>
          <Button variant="contained" color="error" disabled={busy} onClick={() => void one()}>
            {t('app.my.cancelOne')}
          </Button>
          {(read.loading || series?.allowed?.includes('cancel')) && (
            <Button color="error" disabled={busy || !series} onClick={() => series && void all(series.version)}>
              {t('app.my.cancelAll')}
            </Button>
          )}
          <Button disabled={busy} onClick={props.onClose}>
            {t('app.keep')}
          </Button>
        </Actions>
      </Box>
    </Dialog>
  );
}
