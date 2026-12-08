/** The organization: a list to switch to another when the session has several, its name otherwise (decision 13). */
import { useNavigate } from 'react-router';
import { useI18n } from '../i18n/provider';
import { useSignedIn } from '../session/session';

export function OrganizationSwitcher(props: { organization: string }) {
  const { t } = useI18n();
  const { session } = useSignedIn();
  const navigate = useNavigate();
  const { organizations } = session;
  if (organizations.length < 2) {
    return <span className="organization-name">{organizations[0]?.name}</span>;
  }
  return (
    <label className="organization-switcher">
      <span className="visually-hidden">{t('app.shell.organization')}</span>
      <select
        value={props.organization}
        onChange={(event) => navigate(`/o/${encodeURIComponent(event.currentTarget.value)}`)}
      >
        {organizations.map((organization) => (
          <option key={organization.id} value={organization.id}>
            {organization.name}
          </option>
        ))}
      </select>
    </label>
  );
}
