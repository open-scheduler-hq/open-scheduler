/**
 * The person's menu: account settings, all their bookings and notification settings (in an organization), the
 * organization's administration
 * (for its admins and for a workspace's admins) and the instance's
 * (for instance admins), and signing out.
 */
import { useState } from 'react';
import { Link } from 'react-router';
import { useI18n } from '../i18n/provider';
import { useSignedIn } from '../session/session';
import { Disclosure } from './disclosure';

export function UserMenu(props: { organization: string | null; admin?: boolean }) {
  const { t } = useI18n();
  const { session, signOut } = useSignedIn();
  const [failed, setFailed] = useState(false);
  const out = async () => {
    setFailed(false);
    setFailed(!(await signOut()));
  };
  return (
    <Disclosure label={session.user.display_name || session.user.email} className="user-menu">
      <ul className="menu-list">
        <li>
          <Link to="/settings/profile">{t('app.shell.account')}</Link>
        </li>
        {props.organization && (
          <li>
            <Link to={`/o/${encodeURIComponent(props.organization)}/my`}>{t('app.shell.myBookings')}</Link>
          </li>
        )}
        {props.organization && (
          <li>
            <Link to={`/o/${encodeURIComponent(props.organization)}/settings/notifications`}>
              {t('app.shell.notificationSettings')}
            </Link>
          </li>
        )}
        {props.organization && props.admin && (
          <li>
            <Link to={`/o/${encodeURIComponent(props.organization)}/admin`}>{t('app.shell.administration')}</Link>
          </li>
        )}
        {session.instance_admin && (
          <li>
            <Link to="/admin">{t('app.shell.instanceAdministration')}</Link>
          </li>
        )}
        <li>
          <button type="button" className="link-button" onClick={() => void out()}>
            {t('app.shell.signOut')}
          </button>
          {failed && (
            <p className="notice problem" role="alert">
              {t('app.shell.signOutFailed')}
            </p>
          )}
        </li>
      </ul>
    </Disclosure>
  );
}
