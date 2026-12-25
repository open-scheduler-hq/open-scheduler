/**
 * A series' page (`/o/:org/series/:id`): the series with its rule in words, approve and decline (its requested
 * dates) and cancel, as `include=allowed` says. 403: the person can't see it; 404: not found.
 */
import type { ApiClient, Series } from '@open-scheduler/core';
import { useState } from 'react';
import { useParams } from 'react-router';
import { StatusLine } from '../admin/status-line';
import { unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { decideSeries } from '../reads/decide';
import { DecisionActions } from '../reads/decision-actions';
import { Described } from '../reads/describe';
import { readNames } from '../reads/names';
import { useClients } from '../session/session';
import { Empty } from '../ui/empty';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import { BookingCard, peopleAround } from './booking';
import { NotFound } from './not-found';

const SERIES_DONE = {
  approve: 'app.series.approved',
  decline: 'app.series.declined',
  cancel: 'app.series.cancelled',
} as const;

async function readSeries(library: ApiClient, id: string, signal: AbortSignal) {
  const series = await unwrap(
    library.GET('/v1/series/{series_id}', {
      params: { path: { series_id: id }, query: { include: 'allowed' } },
      signal,
    }),
  );
  const users = await peopleAround(library, series, signal, series.id);
  const names = await readNames(library, { workspaces: [series.workspace_id], users }, signal);
  return { series, names };
}

export function SeriesPage() {
  const { t } = useI18n();
  const { org = '', series: id = '' } = useParams();
  const { library } = useClients();
  const [note, setNote] = useState<string | null>(null);
  const state = useApi((signal) => readSeries(library, id, signal), [library, id]);
  if (state.problem?.status === 404) return <NotFound />;
  if (state.problem?.status === 403) {
    return (
      <Page title={t('app.series.title')}>
        <Empty title={t('app.series.private')} />
      </Page>
    );
  }
  const data = state.data;
  const series: Series | undefined = data?.series;
  const allowed = series?.allowed ?? [];
  const title =
    series && data
      ? (data.names.bookingType(series.booking_type_id)?.name ?? t('app.series.title'))
      : t('app.series.title');
  return (
    <Page title={title}>
      <StatusLine>{note}</StatusLine>
      <Loaded loading={state.loading} problem={state.problem} reload={state.reload}>
        {series && data && (
          <BookingCard>
            <Described item={series} names={data.names} organization={org} />
            <DecisionActions
              canDecide={allowed.includes('approve')}
              canCancel={allowed.includes('cancel')}
              cancelLabel={t('app.series.cancel')}
              decide={(decision, comment) => decideSeries(library, series.id, decision, series.version, comment)}
              onDecided={(decision) => {
                setNote(t(SERIES_DONE[decision]));
                state.reload();
              }}
              onStale={() => {
                setNote(t('app.series.changed'));
                state.reload();
              }}
            />
          </BookingCard>
        )}
      </Loaded>
    </Page>
  );
}
