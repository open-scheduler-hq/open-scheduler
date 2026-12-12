/**
 * The organization: a list to switch to another when the session has several, its name otherwise (decision 13).
 * Choosing in the list switches nothing until "Switch": on some platforms an arrow key on the closed list changes it
 * at once (WCAG 3.2.2).
 */
import { type FormEvent, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { useI18n } from '../i18n/provider';
import { useSignedIn } from '../session/session';

export function OrganizationSwitcher(props: { organization: string }) {
  const { t } = useI18n();
  const { session } = useSignedIn();
  const navigate = useNavigate();
  const [chosen, setChosen] = useState(props.organization);
  useEffect(() => setChosen(props.organization), [props.organization]);
  const { organizations } = session;
  if (organizations.length < 2) {
    return <span className="organization-name">{organizations[0]?.name}</span>;
  }
  const go = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (chosen !== props.organization) navigate(`/o/${encodeURIComponent(chosen)}`);
  };
  return (
    <form className="organization-switcher" onSubmit={go}>
      <label>
        <span className="visually-hidden">{t('app.shell.organization')}</span>
        <select value={chosen} onChange={(event) => setChosen(event.currentTarget.value)}>
          {organizations.map((organization) => (
            <option key={organization.id} value={organization.id}>
              {organization.name}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className="button" aria-label={t('app.shell.switchOrganization')}>
        {t('app.shell.switch')}
      </button>
    </form>
  );
}
