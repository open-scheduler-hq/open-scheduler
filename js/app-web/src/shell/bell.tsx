/** The bell: the person's unread notices (decision 10), linking to the inbox. */
import NotificationsNoneOutlined from '@mui/icons-material/NotificationsNoneOutlined';
import Badge from '@mui/material/Badge';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { useI18n } from '../i18n/provider';

/** Sent on the window when notices were marked read here, so the bell reads its count again. */
export const NOTICES_READ = 'os-app:notices-read';

export function noticesRead(): void {
  window.dispatchEvent(new Event(NOTICES_READ));
}

/** Calls `changed` whenever notices were marked read on this page. */
export function useNoticesRead(changed: () => void): void {
  const latest = useRef(changed);
  latest.current = changed;
  useEffect(() => {
    const listener = () => latest.current();
    window.addEventListener(NOTICES_READ, listener);
    return () => window.removeEventListener(NOTICES_READ, listener);
  }, []);
}

export function Bell(props: { organization: string; unread: number | null }) {
  const { t } = useI18n();
  const unread = props.unread ?? 0;
  const shown = unread > 99 ? '99+' : String(unread);
  const name = unread > 0 ? t('app.shell.notificationsUnread', { count: shown }) : t('app.shell.notifications');
  return (
    <Tooltip title={name}>
      <IconButton
        component={Link}
        to={`/o/${encodeURIComponent(props.organization)}/inbox`}
        aria-label={name}
        color="inherit"
        sx={{ flexShrink: 0 }}
      >
        <Badge badgeContent={unread > 0 ? shown : null} color="error">
          <NotificationsNoneOutlined fontSize="small" />
        </Badge>
      </IconButton>
    </Tooltip>
  );
}
