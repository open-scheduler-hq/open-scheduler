/**
 * The roles (`/o/<id>/admin/roles`): each with its preset and how many permissions it gives;
 * "Add missing preset roles" creates and catches up the six presets and says what changed; "New role" makes one from
 * core's and plugins' permissions and opens it.
 */
import type { Problem } from '@open-scheduler/core';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { Field, TextAreaField } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import { checked } from './checkboxes';
import { AdminList } from './list';
import { type RoleOut, readAdminNames, roleName } from './names';
import { PermissionBoxes } from './permissions';
import { adminNotes, refusalText, useRereadOnForbidden } from './refusal';

export const ROLE_FIELDS = { 'role.name_taken': 'name' } as const;

type Translate = (key: string, values?: Record<string, unknown>) => string;

/** A preset's name in the language shown. */
export function presetName(t: Translate, preset: string): string {
  return t(`app.roles.preset.${preset}`);
}

/** The permissions read from `data`, with those of `kept` the form doesn't show (a plugin removed since). */
export function permissionsOf(data: FormData, shown: readonly string[], kept: readonly string[] = []): string[] {
  return [...checked(data, 'permissions'), ...kept.filter((name) => !shown.includes(name))];
}

export function useRolePermissions() {
  const { library } = useClients();
  return useApi((signal) => unwrap(library.GET('/v1/roles/permissions', { signal })), [library]);
}

export function RolesPage() {
  const { t, translator } = useI18n();
  const clients = useClients();
  const { library } = clients;
  const { org = '' } = useParams();
  const navigate = useNavigate();
  const names = useApi((signal) => readAdminNames(clients, signal, { roles: true }), [clients]);
  useRereadOnForbidden(names.problem);
  const permissions = useRolePermissions();
  const [making, setMaking] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<Problem | null>(null);

  const addPresets = async () => {
    setNote(null);
    setRefusal(null);
    try {
      const roles = await unwrap(library.POST('/v1/roles/presets', {}));
      const shown = (role: RoleOut) => roleName(t, role, names.data?.roles ?? []);
      const added = roles.filter((role) => role.created).map(shown);
      const updated = roles.filter((role) => !role.created && role.gained.length > 0).map(shown);
      const parts = [
        ...(added.length > 0 ? [t('app.roles.presetsAdded', { names: added.join(', ') })] : []),
        ...(updated.length > 0 ? [t('app.roles.presetsUpdated', { names: updated.join(', ') })] : []),
      ];
      setNote(parts.length > 0 ? parts.join(' ') : t('app.roles.presetsCurrent'));
      names.reload();
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
    }
  };

  const create = async (data: FormData) => {
    const description = String(data.get('description') ?? '').trim();
    const role = await unwrap(
      library.POST('/v1/roles', {
        body: {
          name: String(data.get('name') ?? '').trim(),
          ...(description ? { description } : {}),
          permissions: checked(data, 'permissions'),
        },
      }),
    );
    navigate(`/o/${org}/admin/roles/${role.id}`);
  };

  return (
    <Page title={t('app.admin.roles')}>
      <p className="list-note" role="status">
        {note}
      </p>
      {refusal && (
        <p className="notice problem" role="alert">
          {refusalText(translator, refusal)}
        </p>
      )}
      <div className="admin-toolbar">
        <button type="button" className="button" onClick={() => void addPresets()}>
          {t('app.roles.presets')}
        </button>
        {!making && (
          <button type="button" className="button primary" onClick={() => setMaking(true)}>
            {t('app.roles.new')}
          </button>
        )}
      </div>
      {making && (
        <section className="admin-section" aria-labelledby="new-role-heading">
          <h2 id="new-role-heading">{t('app.roles.new')}</h2>
          <Loaded loading={permissions.loading} problem={permissions.problem} reload={permissions.reload}>
            <Form
              onSubmit={create}
              submit={t('app.roles.create')}
              codeFields={ROLE_FIELDS}
              notes={adminNotes(t)}
              actions={
                <button type="button" className="button" onClick={() => setMaking(false)}>
                  {t('app.cancel')}
                </button>
              }
            >
              <Field name="name" label={t('app.roles.name')} required autoComplete="off" />
              <TextAreaField name="description" label={t('app.roles.description')} rows={2} />
              <PermissionBoxes permissions={permissions.data ?? []} defaultValues={[]} />
            </Form>
          </Loaded>
        </section>
      )}
      <Loaded loading={names.loading && !names.data} problem={names.problem} reload={names.reload}>
        <AdminList<RoleOut>
          caption={t('app.admin.roles')}
          empty={t('app.roles.none')}
          rows={names.data?.roles ?? []}
          rowKey={(role) => role.id}
          columns={[
            {
              key: 'name',
              label: t('app.roles.name'),
              cell: (role) => (
                <>
                  <Link to={`/o/${org}/admin/roles/${role.id}`}>{roleName(t, role, names.data?.roles ?? [])}</Link>
                  {role.preset && (
                    <span className="tag">{t('app.roles.preset', { preset: presetName(t, role.preset) })}</span>
                  )}
                </>
              ),
            },
            { key: 'description', label: t('app.roles.description'), cell: (role) => role.description ?? '' },
            {
              key: 'permissions',
              label: t('app.roles.permissions'),
              cell: (role) => t('app.roles.count', { count: role.permissions.length }),
            },
          ]}
        />
      </Loaded>
    </Page>
  );
}
