/**
 * The instance's settings (`/admin/settings`; part G plan, decision 12): its name, whether anyone may sign up, and who
 * creates organizations; only what changed is sent, through the confirmation the server may ask for. A new name
 * rereads the status, so the header shows it.
 */
import { useState } from 'react';
import { unwrap } from '../api/problems';
import type { InstanceOut, InstancePatchIn } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients, useSession } from '../session/session';
import { useConfirm } from '../settings/confirm';
import { Field, SelectField } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';

/** What changed between `stored` and the form. */
export function instanceChanges(stored: InstanceOut, data: FormData): InstancePatchIn {
  const changes: InstancePatchIn = {};
  const name = String(data.get('instance_name') ?? '').trim();
  if (name !== stored.instance_name) changes.instance_name = name;
  const signUp = String(data.get('sign_up') ?? '');
  if (signUp !== stored.sign_up) changes.sign_up = signUp as InstancePatchIn['sign_up'];
  const creation = String(data.get('organization_creation') ?? '');
  if (creation !== stored.organization_creation) {
    changes.organization_creation = creation as InstancePatchIn['organization_creation'];
  }
  return changes;
}

export function InstanceSettingsPage() {
  const { t } = useI18n();
  const { app } = useClients();
  const { reload } = useSession();
  const confirm = useConfirm();
  const state = useApi((signal) => unwrap(app.GET('/v1/instance', { signal })), [app]);
  const [saved, setSaved] = useState<InstanceOut | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const stored = saved ?? state.data;

  const save = async (data: FormData) => {
    if (!stored) return;
    setNote(null);
    const changes = instanceChanges(stored, data);
    if (Object.keys(changes).length === 0) {
      setNote(t('app.admin.unchanged'));
      return;
    }
    const answer = await confirm(() => unwrap(app.PATCH('/v1/instance', { body: changes })));
    setSaved(answer);
    setNote(t('app.admin.saved'));
    if (changes.instance_name !== undefined) await reload();
  };

  return (
    <Page title={t('app.instance.settings')}>
      <p className="list-note" role="status">
        {note}
      </p>
      <Loaded loading={state.loading && !state.data} problem={state.problem} reload={state.reload}>
        {stored && (
          <Form onSubmit={save} submit={t('app.save')}>
            <Field
              name="instance_name"
              label={t('app.instanceSettings.name')}
              hint={t('app.instanceSettings.nameHint')}
              required
              maxLength={200}
              autoComplete="off"
              defaultValue={stored.instance_name}
            />
            <SelectField
              name="sign_up"
              label={t('app.instanceSettings.signUp')}
              defaultValue={stored.sign_up}
              options={[
                { value: 'closed', label: t('app.instanceSettings.signUpClosed') },
                { value: 'open', label: t('app.instanceSettings.signUpOpen') },
              ]}
            />
            <SelectField
              name="organization_creation"
              label={t('app.instanceSettings.creation')}
              defaultValue={stored.organization_creation}
              options={[
                { value: 'instance_admins', label: t('app.instanceSettings.creationAdmins') },
                { value: 'everyone', label: t('app.instanceSettings.creationEveryone') },
              ]}
            />
          </Form>
        )}
      </Loaded>
    </Page>
  );
}
