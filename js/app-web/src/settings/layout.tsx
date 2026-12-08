/**
 * The settings (part F plan, Task 12): the account's sections, then the current organization's, beside the page. A
 * provider's refusal that came back here (`?oidc_error=`, `provider_error`) shows once and leaves the address.
 */
import { useEffect, useState } from 'react';
import { NavLink, Outlet, useSearchParams } from 'react-router';
import { useI18n } from '../i18n/provider';
import { oidcErrorText, providerReason } from '../pages/sign-in';
import { useSignedIn } from '../session/session';

export interface SettingsSection {
  path: string;
  label: string;
}

/** The account's sections, by their path under `/settings/`, and their texts. */
export const ACCOUNT_SECTIONS: readonly SettingsSection[] = [
  { path: 'profile', label: 'app.settings.profile' },
  { path: 'password', label: 'app.settings.password' },
  { path: 'second-factor', label: 'app.settings.secondFactor' },
];

/** The organization's sections, by their path under `/o/<id>/settings/`. */
export const ORGANIZATION_SECTIONS: readonly SettingsSection[] = [];

/** `organization`: the one whose sections show (the page's, else the session's current one), or null. */
export function SettingsLayout(props: { organization?: string | null }) {
  const { t } = useI18n();
  const { session } = useSignedIn();
  const [search, setSearch] = useSearchParams();
  const [refusal, setRefusal] = useState<{ text: string; reason: string | null } | null>(null);
  const organization = props.organization ?? session.current_organization;

  useEffect(() => {
    if (!search.has('oidc_error') && !search.has('provider_error')) return;
    const text = oidcErrorText(search.get('oidc_error'), t);
    if (text) setRefusal({ text, reason: providerReason(search.get('provider_error')) });
    const rest = new URLSearchParams(search);
    rest.delete('oidc_error');
    rest.delete('provider_error');
    setSearch(rest, { replace: true });
  }, [search, setSearch, t]);

  const base = organization ? `/o/${encodeURIComponent(organization)}/settings` : null;
  return (
    <div className="settings">
      <nav className="settings-nav" aria-label={t('app.settings.title')}>
        <h2>{t('app.settings.account')}</h2>
        <ul>
          {ACCOUNT_SECTIONS.map((section) => (
            <li key={section.path}>
              <NavLink to={`/settings/${section.path}`}>{t(section.label)}</NavLink>
            </li>
          ))}
        </ul>
        {base && ORGANIZATION_SECTIONS.length > 0 && (
          <>
            <h2>{session.organizations.find((item) => item.id === organization)?.name}</h2>
            <ul>
              {ORGANIZATION_SECTIONS.map((section) => (
                <li key={section.path}>
                  <NavLink to={`${base}/${section.path}`}>{t(section.label)}</NavLink>
                </li>
              ))}
            </ul>
          </>
        )}
      </nav>
      <div className="settings-body">
        {refusal && (
          <div className="notice problem" role="alert">
            <p>{refusal.text}</p>
            {refusal.reason && <p>{t('app.signIn.providerSaid', { reason: refusal.reason })}</p>}
          </div>
        )}
        <Outlet />
      </div>
    </div>
  );
}
