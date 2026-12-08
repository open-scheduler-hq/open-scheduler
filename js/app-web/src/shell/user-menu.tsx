/** The person's menu: account settings, notification settings (in an organization), and signing out. */
import { Link } from 'react-router';
import { useI18n } from '../i18n/provider';
import { useSignedIn } from '../session/session';
import { Disclosure } from './disclosure';

export function UserMenu(props: { organization: string | null }) {
  const { t } = useI18n();
  const { session, signOut } = useSignedIn();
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
          <button type="button" className="link-button" onClick={() => void signOut()}>
            {t('app.shell.signOut')}
          </button>
        </li>
      </ul>
    </Disclosure>
  );
}
