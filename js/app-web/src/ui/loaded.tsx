/** What a read shows before its data: a loading line, or its problem with "Try again". */
import type { Problem } from '@open-scheduler/core';
import type { ReactNode } from 'react';
import { useI18n } from '../i18n/provider';

export function Loaded(props: { loading: boolean; problem: Problem | null; reload(): void; children: ReactNode }) {
  const { t, translator } = useI18n();
  if (props.problem) {
    return (
      <div className="read-problem">
        <p role="alert">{translator.formatProblem(props.problem)}</p>
        <button type="button" className="button" onClick={props.reload}>
          {t('app.retry')}
        </button>
      </div>
    );
  }
  if (props.loading) {
    return (
      <p className="read-loading" aria-busy="true">
        {t('app.loading')}
      </p>
    );
  }
  return <>{props.children}</>;
}

/** "Show more" under a paged list, while there is a next page. */
export function ShowMore(props: { more: boolean; loading: boolean; onMore(): void }) {
  const { t } = useI18n();
  if (!props.more) return null;
  return (
    <p className="show-more">
      <button type="button" className="button" disabled={props.loading} onClick={props.onMore}>
        {t('app.showMore')}
      </button>
    </p>
  );
}
