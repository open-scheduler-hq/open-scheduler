/**
 * What a read shows before its data: grey lines where it will stand, or its problem with "Try again". A list that is
 * read again after a change stays as it is meanwhile (`kept`), and under the problem should that fail.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Skeleton from '@mui/material/Skeleton';
import type { Problem } from '@open-scheduler/core';
import type { ReactNode } from 'react';
import { useI18n } from '../i18n/provider';
import { Notice } from './notice';

export function Loaded(props: {
  loading: boolean;
  problem: Problem | null;
  reload(): void;
  /** Whether it was read before: `list.data !== undefined`, for a list with a dialog over it. */
  kept?: boolean;
  /** What the page says itself where the server had a fault: what it couldn't read. Without it, one sentence for all. */
  unread?: string;
  /** One grey line, for a read whose answer is a line itself. */
  line?: boolean;
  children: ReactNode;
}) {
  const { t, translator } = useI18n();
  if (props.kept) {
    return (
      <>
        {props.problem && (
          <Box sx={{ mb: 2 }}>
            <Loaded
              loading={false}
              problem={props.problem}
              reload={props.reload}
              {...(props.unread !== undefined && { unread: props.unread })}
            >
              {null}
            </Loaded>
          </Box>
        )}
        {props.children}
      </>
    );
  }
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
        {(props.problem.status >= 500 && props.unread) || translator.formatProblem(props.problem)}
      </Notice>
    );
  }
  if (props.loading) {
    return (
      <Box className="read-loading" aria-busy="true" sx={{ maxWidth: 560, py: 0.5 }}>
        <span className="visually-hidden">{t('app.loading')}</span>
        {(props.line ? ['12rem'] : ['46%', '88%', '67%']).map((width) => (
          <Skeleton key={width} width={width} height={22} />
        ))}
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
