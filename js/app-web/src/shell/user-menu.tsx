/** The person's menu: account settings, notification settings (in an organization), and signing out. */
import { useState } from 'react';
import { Link } from 'react-router';
import { useI18n } from '../i18n/provider';
import { useSignedIn } from '../session/session';
import { Disclosure } from './disclosure';

export function UserMenu(props: { organization: string | null }) {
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
            <Link to={`/o/${encodeURIComponent(props.organization)}/settings/notifications`}>
              {t('app.shell.notificationSettings')}
            </Link>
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
