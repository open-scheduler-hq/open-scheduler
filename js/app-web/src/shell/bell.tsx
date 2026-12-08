/** The bell: the person's unread notices (decision 10), linking to the inbox. */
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
  return (
    <Link
      to={`/o/${encodeURIComponent(props.organization)}/inbox`}
      className="bell"
      aria-label={unread > 0 ? t('app.shell.notificationsUnread', { count: shown }) : t('app.shell.notifications')}
    >
      <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">
        <path
          fill="currentColor"
          d="M12 22a2.5 2.5 0 0 0 2.45-2h-4.9A2.5 2.5 0 0 0 12 22Zm7-6V11a7 7 0 0 0-5.5-6.84V3.5a1.5 1.5 0 0 0-3 0v.66A7 7 0 0 0 5 11v5l-2 2v1h18v-1l-2-2Z"
        />
      </svg>
      {unread > 0 && (
        <span className="badge" aria-hidden="true">
          {shown}
        </span>
      )}
    </Link>
  );
}
