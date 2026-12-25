/**
 * The approvals' count: one page of 100 requested bookings and one of 100 series the
 * person may approve; past 99 it shows as `99+`.
 */
import FactCheckOutlined from '@mui/icons-material/FactCheckOutlined';
import Badge from '@mui/material/Badge';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import type { ApiClient } from '@open-scheduler/core';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { unwrap } from '../api/problems';
import { useI18n } from '../i18n/provider';

export const APPROVALS_PAGE = 100;

/** Sent on the window when the person decided a request here, so the header reads its approvals' count again. */
export const APPROVALS_CHANGED = 'os-app:approvals-changed';

export function approvalsChanged(): void {
  window.dispatchEvent(new Event(APPROVALS_CHANGED));
}

/** Calls `changed` whenever the person decided a request on this page. */
export function useApprovalsChanged(changed: () => void): void {
  const latest = useRef(changed);
  latest.current = changed;
  useEffect(() => {
    const listener = () => latest.current();
    window.addEventListener(APPROVALS_CHANGED, listener);
    return () => window.removeEventListener(APPROVALS_CHANGED, listener);
  }, []);
}

/** How many wait for the person's decision: a number up to 99, or `99+`. */
export async function readApprovalsCount(library: ApiClient): Promise<string> {
  const query = { approvable: true, limit: APPROVALS_PAGE };
  const [bookings, series] = await Promise.all([
    unwrap(library.GET('/v1/bookings', { params: { query } })),
    unwrap(library.GET('/v1/series', { params: { query } })),
  ]);
  // A listed series' own dates count once, as the series (the approvals page shows them under it).
  const listed = new Set(series.items.map((item) => item.id));
  const alone = bookings.items.filter((item) => !(item.series_id && listed.has(item.series_id)));
  const count = alone.length + series.items.length;
  return bookings.next_cursor || series.next_cursor || count > 99 ? '99+' : String(count);
}

/**
 * The link to the approvals: its word and the count beside it; `narrow`, an icon with the count, named in words, so a
 * phone's header keeps one line (M10 spec §2.4).
 */
export function ApprovalsLink(props: { organization: string; count: string | null; narrow?: boolean }) {
  const { t } = useI18n();
  const waiting = props.count && props.count !== '0' ? props.count : null;
  const named = waiting ? t('app.shell.approvalsWaiting', { count: waiting }) : t('app.shell.approvals');
  const to = `/o/${encodeURIComponent(props.organization)}/approvals`;
  if (props.narrow) {
    return (
      <Tooltip title={named}>
        <IconButton component={Link} to={to} aria-label={named} color="inherit" sx={{ flexShrink: 0 }}>
          <Badge badgeContent={waiting} color="primary">
            <FactCheckOutlined fontSize="small" />
          </Badge>
        </IconButton>
      </Tooltip>
    );
  }
  return (
    <Button
      component={Link}
      to={to}
      variant="text"
      startIcon={<FactCheckOutlined />}
      aria-label={named}
      sx={{ flexShrink: 0, minWidth: 0, '& .MuiButton-startIcon': { mr: { xs: 0, md: 0.875 } } }}
    >
      {/* Between a phone and a desktop the icon and the count say it: the names beside it need the room. */}
      <Box component="span" sx={{ display: { xs: 'none', md: 'inline' } }}>
        {t('app.shell.approvals')}
      </Box>
      {waiting && <Chip size="small" color="primary" label={waiting} sx={{ ml: 1 }} />}
    </Button>
  );
}
