/**
 * A role (`/o/<id>/admin/roles/<role>`): its name, description and permissions, saved as
 * only what changed (a permission of a plugin removed since stays as it is); where it's assigned, to whom; deleting
 * it once it isn't assigned any more.
 */
import type { Problem } from '@open-scheduler/core';
import { useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { usePaged } from '../api/use-paged';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { ConfirmButton } from '../ui/confirm-button';
import { Field, TextAreaField } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded, ShowMore } from '../ui/loaded';
import { Page } from '../ui/page';
import { AdminList, useFocusLater } from './list';
import { principalName, type RoleAssignmentOut, type RoleOut, readAdminNames, roleName, scopeName } from './names';
import { PermissionBoxes } from './permissions';
import { adminNotes, refusalText, useRereadOnForbidden } from './refusal';
import { permissionsOf, ROLE_FIELDS, useRolePermissions } from './roles';

export const ASSIGNMENTS_PAGE = 50;

/** What changed between `role` and the form, as the PATCH takes it. */
export function roleChanges(
  role: RoleOut,
  data: FormData,
  shown: readonly string[],
): { name?: string; description?: string | null; permissions?: string[] } {
  const changes: { name?: string; description?: string | null; permissions?: string[] } = {};
  const name = String(data.get('name') ?? '').trim();
  if (name !== role.name) changes.name = name;
  const description = String(data.get('description') ?? '').trim();
  if (description !== (role.description ?? '')) changes.description = description || null;
  const permissions = permissionsOf(data, shown, role.permissions);
  const same =
    permissions.length === role.permissions.length && permissions.every((item) => role.permissions.includes(item));
  if (!same) changes.permissions = permissions;
  return changes;
}

export function RolePage() {
  const { t, translator } = useI18n();
  const clients = useClients();
  const { library } = clients;
  const { org = '', role: id = '' } = useParams();
  const navigate = useNavigate();
  const role = useApi(
    (signal) => unwrap(library.GET('/v1/roles/{role_id}', { params: { path: { role_id: id } }, signal })),
    [library, id],
  );
  useRereadOnForbidden(role.problem);
  const permissions = useRolePermissions();
  const [note, setNote] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const later = useFocusLater();

  if (role.problem?.status === 404) {
    return (
      <Page title={t('app.admin.roles')}>
        <p>{t('app.roles.gone')}</p>
        <p>
          <Link to={`/o/${org}/admin/roles`}>{t('app.roles.all')}</Link>
        </p>
      </Page>
    );
  }

  const shown = (permissions.data ?? []).map((permission) => permission.name);
  const save = async (data: FormData) => {
    if (!role.data) return;
    const changes = roleChanges(role.data, data, shown);
    if (Object.keys(changes).length === 0) {
      setNote(t('app.admin.unchanged'));
      return;
    }
    setNote(null);
    await unwrap(library.PATCH('/v1/roles/{role_id}', { params: { path: { role_id: id } }, body: changes }));
    setNote(t('app.admin.saved'));
    // The form is drawn again from the reread role: the focus goes to what says it's saved.
    later(() => statusLine.current?.focus());
    role.reload();
  };

  const remove = async () => {
    setRefusal(null);
    try {
      await unwrap(library.DELETE('/v1/roles/{role_id}', { params: { path: { role_id: id } } }));
      navigate(`/o/${org}/admin/roles`);
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
    }
  };

  return (
    <Page title={role.data ? roleName(t, role.data, []) : t('app.admin.roles')}>
      <p>
        <Link to={`/o/${org}/admin/roles`}>{t('app.roles.all')}</Link>
      </p>
      <Loaded
        loading={(role.loading && !role.data) || (permissions.loading && !permissions.data)}
        problem={role.problem ?? permissions.problem}
        reload={() => {
          role.reload();
          permissions.reload();
        }}
      >
        {role.data && (
          <>
            <p className="list-note" role="status" tabIndex={-1} ref={statusLine}>
              {note}
            </p>
            <Form
              key={role.data.updated_at}
              onSubmit={save}
              submit={t('app.save')}
              codeFields={ROLE_FIELDS}
              notes={adminNotes(t)}
            >
              <Field
                name="name"
                label={t('app.roles.name')}
                required
                autoComplete="off"
                defaultValue={role.data.name}
              />
              <TextAreaField
                name="description"
                label={t('app.roles.description')}
                rows={2}
                defaultValue={role.data.description ?? ''}
              />
              <PermissionBoxes permissions={permissions.data ?? []} defaultValues={role.data.permissions} />
            </Form>
            <Assignments role={role.data} />
            <section className="admin-section danger-zone" aria-labelledby="delete-role-heading">
              <h2 id="delete-role-heading" className="visually-hidden">
                {t('app.roles.delete')}
              </h2>
              <ConfirmButton
                label={t('app.roles.delete')}
                confirm={t('app.roles.deleteConfirm', { name: roleName(t, role.data, []) })}
                onConfirm={() => void remove()}
              />
              {refusal && (
                <p className="field-error" role="alert">
                  {refusalText(translator, refusal)}
                </p>
              )}
            </section>
          </>
        )}
      </Loaded>
    </Page>
  );
}

/** Where a role is assigned, to whom: a group, a member or everyone, in the organization or a workspace. */
function Assignments(props: { role: RoleOut }) {
  const { t } = useI18n();
  const clients = useClients();
  const { library } = clients;
  const { org = '' } = useParams();
  const names = useApi(
    (signal) => readAdminNames(clients, signal, { members: true, groups: true, workspaces: true }),
    [clients],
  );
  const paged = usePaged<RoleAssignmentOut>(
    (cursor, signal) =>
      unwrap(
        library.GET('/v1/role-assignments', {
          params: { query: { role_id: props.role.id, limit: ASSIGNMENTS_PAGE, ...(cursor ? { cursor } : {}) } },
          signal,
        }),
      ),
    [library, props.role.id],
    (assignment) => assignment.id,
  );
  const known = names.data;
  return (
    <section className="admin-section" aria-labelledby="role-assignments-heading">
      <h2 id="role-assignments-heading">{t('app.roles.assigned')}</h2>
      <Loaded
        loading={(paged.loading && !paged.items) || (names.loading && !names.data)}
        problem={paged.problem ?? names.problem}
        reload={() => {
          paged.reload();
          names.reload();
        }}
      >
        {known && (
          <AdminList<RoleAssignmentOut>
            caption={t('app.roles.assigned')}
            empty={t('app.roles.notAssigned')}
            rows={paged.items ?? []}
            rowKey={(assignment) => assignment.id}
            columns={[
              {
                key: 'who',
                label: t('app.roles.who'),
                cell: (assignment) => principalName(t, known, assignment.principal),
              },
              {
                key: 'where',
                label: t('app.roles.where'),
                cell: (assignment) => scopeName(t, known, assignment.workspace_id),
              },
            ]}
          />
        )}
        <ShowMore more={paged.more} loading={paged.loading} onMore={paged.showMore} />
      </Loaded>
      <p>
        <Link to={`/o/${org}/admin/assignments`}>{t('app.roles.manage')}</Link>
      </p>
    </section>
  );
}
