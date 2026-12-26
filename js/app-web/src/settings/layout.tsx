/**
 * The settings: the account's sections, then the organization's (the page's, else the
 * session's current one) with its plugins' user panels, beside the page. A provider's refusal that came back here
 * (`?oidc_error=`, `provider_error`) shows once and leaves the address.
 */
import Box from '@mui/material/Box';
import { useEffect, useState } from 'react';
import { Outlet, useParams, useSearchParams } from 'react-router';
import { useI18n } from '../i18n/provider';
import { oidcErrorText, providerReason } from '../pages/sign-in';
import { nameOf, usePlugins } from '../plugins/load';
import { accountOrganization, useSignedIn } from '../session/session';
import { Notice } from '../ui/notice';
import { Sections } from '../ui/sections';

export interface SettingsSection {
  path: string;
  label: string;
}

/** The account's sections, by their path under `/settings/`, and their texts. */
export const ACCOUNT_SECTIONS: readonly SettingsSection[] = [
  { path: 'profile', label: 'app.settings.profile' },
  { path: 'password', label: 'app.settings.password' },
  { path: 'second-factor', label: 'app.settings.secondFactor' },
  { path: 'sign-in', label: 'app.settings.signIn' },
  { path: 'sessions', label: 'app.settings.sessions' },
  { path: 'tokens', label: 'app.settings.tokens' },
];

/** The organization's sections, by their path under `/o/<id>/settings/`; its plugins' panels follow them. */
export const ORGANIZATION_SECTIONS: readonly SettingsSection[] = [
  { path: 'notifications', label: 'app.settings.notifications' },
  { path: 'substitutes', label: 'app.settings.substitutes' },
];

/** `organization`: the one whose sections show; by default the page's, else the session's current one. */
export function SettingsLayout(props: { organization?: string | null }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { session } = useSignedIn();
  const { org } = useParams();
  const [search, setSearch] = useSearchParams();
  const [refusal, setRefusal] = useState<{ text: string; reason: string | null } | null>(null);
  const member = (id: string | null | undefined) => session.organizations.some((item) => item.id === id);
  const organization = props.organization ?? (member(org) ? (org ?? null) : accountOrganization(session));
  const { panels, ready } = usePlugins(organization);

  useEffect(() => {
    if (!search.has('oidc_error') && !search.has('provider_error')) return;
    const text = oidcErrorText(search.get('oidc_error'), i18n);
    if (text) setRefusal({ text, reason: providerReason(search.get('provider_error')) });
    const rest = new URLSearchParams(search);
    rest.delete('oidc_error');
    rest.delete('provider_error');
    setSearch(rest, { replace: true });
  }, [search, setSearch, i18n]);

  const base = organization ? `/o/${encodeURIComponent(organization)}/settings` : null;
  const account = ACCOUNT_SECTIONS.map((section) => ({ to: `/settings/${section.path}`, label: t(section.label) }));
  const own = ORGANIZATION_SECTIONS.map((section) => ({ to: `${base}/${section.path}`, label: t(section.label) }));
  // The plugins' panels have their names from the plugins' texts: they come with them.
  const plugins = (ready ? panels : []).map((panel) => ({
    to: `${base}/panels/${encodeURIComponent(panel.id)}`,
    label: nameOf(t, panel.title, 'panel'),
  }));
  const name = session.organizations.find((item) => item.id === organization)?.name;
  return (
    <Sections
      label={t('app.settings.title')}
      groups={[
        { title: t('app.settings.account'), links: account },
        ...(base ? [{ title: name, links: [...own, ...plugins] }] : []),
      ]}
    >
      {refusal && (
        <Box sx={{ mt: 2.5, mx: { xs: 1.5, sm: 0 } }}>
          <Notice kind="error">
            <p>{refusal.text}</p>
            {refusal.reason && <p>{t('app.signIn.providerSaid', { reason: refusal.reason })}</p>}
          </Notice>
        </Box>
      )}
      <Outlet />
    </Sections>
  );
}
