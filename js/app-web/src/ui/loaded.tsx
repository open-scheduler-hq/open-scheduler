/** What a read shows before its data: grey lines where it will stand, or its problem with "Try again". */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Skeleton from '@mui/material/Skeleton';
import type { Problem } from '@open-scheduler/core';
import type { ReactNode } from 'react';
import { useI18n } from '../i18n/provider';
import { Notice } from './notice';

export function Loaded(props: { loading: boolean; problem: Problem | null; reload(): void; children: ReactNode }) {
  const { t, translator } = useI18n();
  if (props.problem) {
    return (
      <Notice
        kind="error"
        className="read-problem"
        action={
          <Button size="small" variant="text" onClick={props.reload}>
            {t('app.retry')}
          </Button>
        }
      >
        {translator.formatProblem(props.problem)}
      </Notice>
    );
  }
  if (props.loading) {
    return (
      <Box className="read-loading" aria-busy="true" sx={{ maxWidth: 560, py: 0.5 }}>
        <span className="visually-hidden">{t('app.loading')}</span>
        <Skeleton width="46%" height={22} />
        <Skeleton width="88%" height={22} />
        <Skeleton width="67%" height={22} />
      </Box>
    );
  }
  return <>{props.children}</>;
}

/** "Show more" under a paged list, while there is a next page. */
export function ShowMore(props: { more: boolean; loading: boolean; onMore(): void }) {
  const { t } = useI18n();
  if (!props.more) return null;
  return (
    <Box className="show-more" sx={{ mt: 2 }}>
      <Button
        loading={props.loading}
        loadingIndicator={<CircularProgress aria-hidden color="inherit" size={16} />}
        onClick={props.onMore}
      >
        {t('app.showMore')}
      </Button>
    </Box>
  );
}
