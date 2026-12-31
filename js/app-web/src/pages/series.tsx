/**
 * What a series is, in a dialog over the page it's in or on its page (`/o/:org/series/:id`): the series with its rule in
 * words, approve and decline (its requested dates) and cancel, as `include=allowed` says. 403: the person can't see it;
 * 404: not found.
 */
import type { ApiClient, Series } from '@open-scheduler/core';
import { type ReactNode, useState } from 'react';
import { useParams } from 'react-router';
import { unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n, WordsProvider } from '../i18n/provider';
import { bookingChanged } from '../reads/booking-changed';
import { decideSeries } from '../reads/decide';
import { DecisionActions } from '../reads/decision-actions';
import { Described } from '../reads/describe';
import { type Details, noneOf, OnPage } from '../reads/details';
import { readNames } from '../reads/names';
import { myBookingTitle } from '../reads/title';
import { nextStage, WaitingStage } from '../reads/waiting';
import { useClients, useSignedIn } from '../session/session';
import { approvalsChanged } from '../shell/approvals-count';
import { peopleAround } from './booking';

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
  const { org = '', series: id = '' } = useParams();
  return <SeriesDetails id={id} organization={org} frame={(details) => <OnPage {...details} />} />;
}

export function SeriesDetails(props: { id: string; organization: string; frame(details: Details): ReactNode }) {
  const { t } = useI18n();
  const { id } = props;
  const { library } = useClients();
  const { session } = useSignedIn();
  const [note, setNote] = useState<string | null>(null);
  const state = useApi((signal) => readSeries(library, id, signal), [library, id]);
  const data = state.data;
  const series: Series | undefined = data?.series;
  const allowed = series?.allowed ?? [];
  const type = series && data?.names.bookingType(series.booking_type_id);
  const now = (said: string) => {
    setNote(said);
    state.reload();
    bookingChanged(null);
  };
  return props.frame({
    title: myBookingTitle(series, data?.names, session.user.id, t, t('app.series.title')),
    note,
    read: { ...state, loading: state.loading && series?.id !== id },
    none: noneOf(state.problem, { private: t('app.series.private'), gone: t('app.series.gone') }),
    shown:
      series && data
        ? {
            facts: (
              <>
                <WaitingStage item={series} type={type} />
                <Described item={series} names={data.names} organization={props.organization} />
              </>
            ),
            actions: (
              <WordsProvider days={data.names.days(series)}>
                <DecisionActions
                  waits={state.loading}
                  // `allowed` is what the person may do; with no date left waiting, there is nothing to decide.
                  canDecide={allowed.includes('approve') && Boolean(series.approval_stage)}
                  canCancel={allowed.includes('cancel')}
                  cancelLabel={t('app.series.cancel')}
                  decide={(decision, comment) => decideSeries(library, series.id, decision, series.version, comment)}
                  onDecided={(decision, answer) => {
                    const stage = decision === 'approve' ? nextStage(answer, type) : null;
                    now(stage ? t('app.booking.stageApproved', { stage }) : t(SERIES_DONE[decision]));
                    approvalsChanged();
                  }}
                  onStale={() => now(t('app.series.changed'))}
                />
              </WordsProvider>
            ),
          }
        : null,
  });
}
