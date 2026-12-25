/**
 * The organization's settings (`/o/<id>/admin/organization`): its name, its emails'
 * language, who must have a second factor, the groups people who join by their email's domain get, how long an
 * invitation lasts and how long an API token may. Only what changed is sent.
 */
import { useState } from 'react';
import { unwrap } from '../api/problems';
import type { GroupOut, OrganizationAdminOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useShell } from '../products/shell-data';
import { useClients, useSignedIn } from '../session/session';
import { Field, SelectField } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { Checkboxes, checked } from './checkboxes';
import { groupProvider, groupSourceText, MANUAL } from './groups-text';
import { adminNotes, useRereadOnForbidden } from './refusal';
import { StatusLine } from './status-line';

type OrganizationPatch = Partial<
  Pick<
    OrganizationAdminOut,
    'name' | 'language' | 'require_2fa' | 'default_groups' | 'invitation_days' | 'token_max_days'
  >
>;

function sameSet(one: readonly string[], other: readonly string[]): boolean {
  return one.length === other.length && one.every((item) => other.includes(item));
}

/** The settings that changed between `stored` and the form's `data`. */
export function organizationChanges(
  stored: OrganizationAdminOut,
  groups: readonly GroupOut[],
  data: FormData,
): OrganizationPatch {
  const text = (name: string) => String(data.get(name) ?? '').trim();
  const changed: OrganizationPatch = {};
  if (text('name') !== stored.name) changed.name = text('name');
  const language = (text('language') || null) as OrganizationAdminOut['language'];
  if (language !== stored.language) changed.language = language;
  const required = text('require_2fa') as OrganizationAdminOut['require_2fa'];
  if (required !== stored.require_2fa) changed.require_2fa = required;
  if (text('invitation_days') !== String(stored.invitation_days)) {
    changed.invitation_days = Number(text('invitation_days'));
  }
  const tokens = text('token_max_days') === '' ? null : Number(text('token_max_days'));
  if (tokens !== stored.token_max_days) changed.token_max_days = tokens;
  // Only groups set here are offered (decision 8); a default of a gone provider stays as it is, a synced one (which
  // the server refuses as a default) goes when the defaults change.
  const byId = new Map(groups.map((group) => [group.id, group]));
  const manual = (id: string) => byId.get(id)?.source === MANUAL;
  const before = stored.default_groups.filter(manual);
  const chosen = checked(data, 'default_groups');
  if (!sameSet(chosen, before)) {
    const kept = stored.default_groups.filter((id) => {
      const group = byId.get(id);
      return group !== undefined && group.source !== MANUAL && !group.synced;
    });
    changed.default_groups = [...chosen, ...kept];
  }
  return changed;
}

export function OrganizationPage() {
  const { t } = useI18n();
  const { app } = useClients();
  const { session, status, reload } = useSignedIn();
  const shell = useShell();
  const state = useApi(
    async (signal) => {
      const [organization, groups] = await Promise.all([
        unwrap(app.GET('/v1/organization', { signal })),
        unwrap(app.GET('/v1/organization/groups', { signal })),
      ]);
      return { organization, groups: groups.items };
    },
    [app],
  );
  useRereadOnForbidden(state.problem);
  const [note, setNote] = useState<string | null>(null);
  const [required, setRequired] = useState<string | null>(null);

  const save = async (data: FormData) => {
    if (!state.data) return;
    setNote(null);
    const changed = organizationChanges(state.data.organization, state.data.groups, data);
    if (Object.keys(changed).length === 0) {
      setNote(t('app.admin.unchanged'));
      return;
    }
    await unwrap(app.PATCH('/v1/organization', { body: changed }));
    setNote(t('app.admin.saved'));
    state.reload();
    shell?.reload(); // the basics may have set People up (M10 spec §4.3)
    await reload();
  };

  const stored = state.data?.organization;
  const requirement = required ?? stored?.require_2fa ?? 'off';
  return (
    <Page title={t('app.admin.organization')}>
      <StatusLine>{note}</StatusLine>
      <Loaded loading={state.loading && !stored} problem={state.problem} reload={state.reload}>
        {stored && state.data && (
          <Form onSubmit={save} submit={t('app.save')} notes={adminNotes(t)}>
            <Field name="name" label={t('app.organization.name')} defaultValue={stored.name} required maxLength={200} />
            <SelectField
              name="language"
              label={t('app.organization.language')}
              hint={t('app.organization.languageHint')}
              defaultValue={stored.language ?? ''}
              options={[
                { value: '', label: t('app.organization.languageUnset') },
                { value: 'en', label: 'English' },
                { value: 'de', label: 'Deutsch' },
              ]}
            />
            <SelectField
              name="require_2fa"
              label={t('app.organization.secondFactor')}
              hint={t('app.organization.secondFactorHint')}
              defaultValue={stored.require_2fa}
              onChange={setRequired}
              options={[
                { value: 'off', label: t('app.organization.secondFactorOff') },
                { value: 'admins', label: t('app.organization.secondFactorAdmins') },
                { value: 'everyone', label: t('app.organization.secondFactorEveryone') },
              ]}
            />
            {requirement !== 'off' && !session.totp && (
              <Notice kind="warning">{t('app.organization.secondFactorYou')}</Notice>
            )}
            <Checkboxes
              name="default_groups"
              legend={t('app.organization.defaultGroups')}
              hint={t('app.organization.defaultGroupsHint')}
              empty={t('app.organization.noGroups')}
              defaultValues={stored.default_groups}
              options={state.data.groups.map((group) => ({
                value: group.id,
                label: group.name,
                disabled: group.source !== MANUAL,
                hint: groupProvider(group, status) === null ? undefined : groupSourceText(t, group, status),
              }))}
            />
            <Field
              name="invitation_days"
              label={t('app.organization.invitationDays')}
              type="number"
              min={1}
              max={30}
              required
              defaultValue={stored.invitation_days}
            />
            <Field
              name="token_max_days"
              label={t('app.organization.tokenDays')}
              hint={t('app.organization.tokenDaysHint')}
              type="number"
              min={1}
              max={3650}
              defaultValue={stored.token_max_days ?? ''}
            />
          </Form>
        )}
      </Loaded>
    </Page>
  );
}
