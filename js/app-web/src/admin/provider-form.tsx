/**
 * A sign-in provider's form, in a dialog over the providers: `ProviderIn`'s fields, slug and issuer fixed once made (the
 * server answers `value.fixed`), the client secret write-only (empty keeps it; "Remove the client secret" makes it a
 * public client), scopes and email domains as lines, the organization from the instance's. Syncing groups needs a
 * groups claim and an organization, checked here since the server says so without a field. `default_groups` is the
 * API's: shown, never sent. Saving goes through the confirmation the server may ask for.
 */
import { unwrap } from '../api/problems';
import type { OidcProviderOut } from '../api/types';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { useConfirm } from '../settings/confirm';
import { CheckboxField, Field, SelectField, TextAreaField } from '../ui/field';
import { FormColumns, FormPart } from '../ui/form-columns';
import { FormDialog } from '../ui/form-dialog';
import { Hint } from '../ui/hint';
import { formProblem } from './refusal';

export const PROVIDER_FIELDS = { 'oidc.slug_taken': 'slug', 'oidc.discovery_failed': 'issuer' } as const;

const FLAGS = ['allow_sign_up', 'link_by_email', 'checks_second_factor', 'enabled'] as const;

/** The form's values that both a new provider and a change take. */
export interface ProviderValues {
  name: string;
  client_id: string;
  scopes: string[];
  email_verified_claim: string;
  allow_sign_up: boolean;
  link_by_email: boolean;
  checks_second_factor: boolean;
  enabled: boolean;
  organization_id: string | null;
  groups_claim: string | null;
  sync_groups: boolean;
  email_domains: string[];
}

/** The values in `data`, checked: syncing groups without a claim or an organization is refused at those fields. */
export function providerValues(data: FormData): ProviderValues {
  const text = (name: string) => String(data.get(name) ?? '').trim();
  const lines = (name: string) =>
    text(name)
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  const values: ProviderValues = {
    name: text('name'),
    client_id: text('client_id'),
    scopes: lines('scopes'),
    email_verified_claim: text('email_verified_claim'),
    allow_sign_up: data.get('allow_sign_up') !== null,
    link_by_email: data.get('link_by_email') !== null,
    checks_second_factor: data.get('checks_second_factor') !== null,
    enabled: data.get('enabled') !== null,
    organization_id: text('organization_id') || null,
    groups_claim: text('groups_claim') || null,
    sync_groups: data.get('sync_groups') !== null,
    email_domains: lines('email_domains'),
  };
  if (values.sync_groups) {
    const missing = [
      ...(values.groups_claim ? [] : [{ path: ['groups_claim'], code: 'app.providers.syncNeedsClaim' }]),
      ...(values.organization_id ? [] : [{ path: ['organization_id'], code: 'app.providers.syncNeedsOrganization' }]),
    ];
    if (missing.length > 0) throw formProblem(missing);
  }
  return values;
}

/** What changed between `provider` and `values`, with the secret only when typed (or removed). */
export function providerChanges(
  provider: OidcProviderOut,
  values: ProviderValues,
  secret: { typed: string; remove: boolean },
): Partial<ProviderValues> & { client_secret?: string | null } {
  const changes: Partial<ProviderValues> & { client_secret?: string | null } = {};
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  for (const key of Object.keys(values) as (keyof ProviderValues)[]) {
    if (!same(values[key], provider[key] ?? null)) Object.assign(changes, { [key]: values[key] });
  }
  if (secret.remove) changes.client_secret = null;
  else if (secret.typed) changes.client_secret = secret.typed;
  return changes;
}

/** The provider to change, or a new one. */
export function ProviderDialog(props: {
  provider?: OidcProviderOut;
  organizations: readonly { id: string; name: string }[];
  /** `provider`: as it is now; null when nothing was changed. */
  onSaved(provider: OidcProviderOut | null): void;
  onClose(): void;
}) {
  const { t } = useI18n();
  const { app } = useClients();
  const confirm = useConfirm();
  const { provider } = props;

  const save = async (data: FormData) => {
    const values = providerValues(data);
    const typed = String(data.get('client_secret') ?? '');
    if (provider) {
      const changes = providerChanges(provider, values, { typed, remove: data.get('remove_secret') !== null });
      if (Object.keys(changes).length === 0) return props.onSaved(null);
      const change = { params: { path: { provider_id: provider.id } }, body: changes };
      props.onSaved(await confirm(() => unwrap(app.PATCH('/v1/instance/oidc-providers/{provider_id}', change))));
      return;
    }
    const body = {
      ...values,
      slug: String(data.get('slug') ?? '').trim(),
      issuer: String(data.get('issuer') ?? '').trim(),
      ...(typed ? { client_secret: typed } : {}),
    };
    props.onSaved(await confirm(() => unwrap(app.POST('/v1/instance/oidc-providers', { body }))));
  };

  return (
    <FormDialog
      title={provider ? t('app.providers.editForm', { name: provider.name }) : t('app.providers.newForm')}
      submit={t(provider ? 'app.save' : 'app.providers.create')}
      maxWidth="md"
      codeFields={PROVIDER_FIELDS}
      onClose={props.onClose}
      onSubmit={save}
    >
      <FormColumns>
        <FormPart>
          <Field
            name="name"
            label={t('app.providers.name')}
            required
            maxLength={200}
            defaultValue={provider?.name ?? ''}
          />
          <Field
            name="slug"
            label={t('app.providers.slug')}
            hint={t('app.providers.slugHint')}
            required
            readOnly={provider !== undefined}
            autoComplete="off"
            defaultValue={provider?.slug ?? ''}
          />
          <Field
            name="issuer"
            label={t('app.providers.issuer')}
            hint={t('app.providers.issuerHint')}
            type="url"
            required
            readOnly={provider !== undefined}
            autoComplete="off"
            defaultValue={provider?.issuer ?? ''}
          />
          <Field
            name="client_id"
            label={t('app.providers.clientId')}
            required
            autoComplete="off"
            defaultValue={provider?.client_id ?? ''}
          />
          <Field
            name="client_secret"
            label={t('app.providers.clientSecret')}
            type="password"
            autoComplete="new-password"
            hint={provider?.has_client_secret ? t('app.providers.secretSet') : t('app.providers.secretHint')}
          />
          {provider?.has_client_secret && (
            <CheckboxField name="remove_secret" label={t('app.providers.removeSecret')} />
          )}
          <TextAreaField
            name="scopes"
            label={t('app.providers.scopes')}
            hint={t('app.providers.scopesHint')}
            rows={3}
            defaultValue={(provider?.scopes ?? ['openid', 'email', 'profile']).join('\n')}
          />
          <Field
            name="email_verified_claim"
            label={t('app.providers.emailVerifiedClaim')}
            hint={t('app.providers.emailVerifiedClaimHint')}
            autoComplete="off"
            defaultValue={provider?.email_verified_claim ?? 'email_verified'}
          />
        </FormPart>
        <FormPart>
          {FLAGS.map((flag) => (
            <CheckboxField
              key={flag}
              name={flag}
              label={t(`app.providers.${flag}`)}
              hint={t(`app.providers.${flag}.hint`)}
              defaultChecked={provider ? provider[flag] : flag === 'enabled'}
            />
          ))}
          <SelectField
            name="organization_id"
            label={t('app.providers.organization')}
            hint={t('app.providers.organizationHint')}
            defaultValue={provider?.organization_id ?? ''}
            options={[
              { value: '', label: t('app.providers.noOrganization') },
              ...props.organizations.map((organization) => ({ value: organization.id, label: organization.name })),
            ]}
          />
          <Field
            name="groups_claim"
            label={t('app.providers.groupsClaim')}
            hint={t('app.providers.groupsClaimHint')}
            autoComplete="off"
            defaultValue={provider?.groups_claim ?? ''}
          />
          <CheckboxField
            name="sync_groups"
            label={t('app.providers.syncGroups')}
            hint={t('app.providers.syncGroupsHint')}
            defaultChecked={provider?.sync_groups ?? false}
          />
          <TextAreaField
            name="email_domains"
            label={t('app.providers.emailDomains')}
            hint={t('app.providers.emailDomainsHint')}
            rows={2}
            defaultValue={(provider?.email_domains ?? []).join('\n')}
          />
          {provider && <Hint>{t('app.providers.defaultGroups', { count: provider.default_groups.length })}</Hint>}
        </FormPart>
      </FormColumns>
    </FormDialog>
  );
}
