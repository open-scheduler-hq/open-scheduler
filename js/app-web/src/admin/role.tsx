/**
 * A role's dialogs over the list of roles: a new one from core's and plugins' permissions; and one that is there
 * (`/o/<id>/admin/roles/<role>`), of which only what changed is saved (a permission of a plugin removed since stays as
 * it is), with where it's assigned, to whom, and deleting it once it isn't assigned any more.
 */
import Typography from '@mui/material/Typography';
import type { Problem } from '@open-scheduler/core';
import { useId, useState } from 'react';
import { Link, useParams } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { usePaged } from '../api/use-paged';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { Field, TextAreaField } from '../ui/field';
import { FormColumns } from '../ui/form-columns';
import { FormDialog, useDialogDone } from '../ui/form-dialog';
import { Loaded, ShowMore } from '../ui/loaded';
import { checked } from './checkboxes';
import { DeleteZone } from './delete-zone';
import { AdminList } from './list';
import { principalName, type RoleAssignmentOut, type RoleOut, readAdminNames, roleName, scopeName } from './names';
import { together } from './over-list';
import { PermissionBoxes, type PermissionOut } from './permissions';
import { adminNotes, refusalText, useRereadOnForbidden } from './refusal';
import { useRightsChanged } from './rights';

export const ASSIGNMENTS_PAGE = 50;

const ROLE_FIELDS = { 'role.name_taken': 'name' } as const;

/** What changed between `role` and the form, as the PATCH takes it; `shown`: the permissions the form has. */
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
  // Those of a plugin removed since aren't in the form, and stay.
  const permissions = [...checked(data, 'permissions'), ...role.permissions.filter((item) => !shown.includes(item))];
  const same =
    permissions.length === role.permissions.length && permissions.every((item) => role.permissions.includes(item));
  if (!same) changes.permissions = permissions;
  return changes;
}

function useRolePermissions() {
  const { library } = useClients();
  return useApi((signal) => unwrap(library.GET('/v1/roles/permissions', { signal })), [library]);
}

function RoleFields(props: { role?: RoleOut; permissions: readonly PermissionOut[] }) {
  const { t } = useI18n();
  const { role } = props;
  return (
    <>
      <FormColumns>
        <Field name="name" label={t('app.roles.name')} required autoComplete="off" defaultValue={role?.name} />
        <TextAreaField
          name="description"
          label={t('app.roles.description')}
          rows={2}
          defaultValue={role?.description ?? ''}
        />
      </FormColumns>
      <PermissionBoxes permissions={props.permissions} defaultValues={role?.permissions ?? []} />
    </>
  );
}

export function NewRole(props: { onClose(): void; onMade(role: RoleOut): void }) {
  const { t } = useI18n();
  const { library } = useClients();
  const permissions = useRolePermissions();
  const create = async (data: FormData) => {
    const description = String(data.get('description') ?? '').trim();
    props.onMade(
      await unwrap(
        library.POST('/v1/roles', {
          body: {
            name: String(data.get('name') ?? '').trim(),
            ...(description ? { description } : {}),
            permissions: checked(data, 'permissions'),
          },
        }),
      ),
    );
  };
  return (
    <FormDialog
      title={t('app.roles.new')}
      submit={t('app.roles.create')}
      maxWidth="md"
      reading={together(permissions)}
      codeFields={ROLE_FIELDS}
      notes={adminNotes(t)}
      onClose={props.onClose}
      onSubmit={create}
    >
      <RoleFields permissions={permissions.data ?? []} />
    </FormDialog>
  );
}

export function EditRole(props: {
  id: string;
  /** The roles of the list: this one has its name there. */
  roles: readonly RoleOut[];
  onClose(): void;
  /** `role`: as it is now; null when nothing was changed. */
  onSaved(role: RoleOut | null): void;
  onDeleted(name: string): void;
}) {
  const { t } = useI18n();
  const { library } = useClients();
  const rightsChanged = useRightsChanged();
  const { id, roles } = props;
  const role = useApi(
    (signal) => unwrap(library.GET('/v1/roles/{role_id}', { params: { path: { role_id: id } }, signal })),
    [library, id],
  );
  useRereadOnForbidden(role.problem);
  const permissions = useRolePermissions();
  const known = role.data ?? roles.find((item) => item.id === id);
  const name = known && roleName(t, known, roles);

  const save = async (data: FormData) => {
    if (!role.data) return;
    const shown = (permissions.data ?? []).map((permission) => permission.name);
    const changes = roleChanges(role.data, data, shown);
    if (Object.keys(changes).length === 0) return props.onSaved(null);
    props.onSaved(
      await unwrap(library.PATCH('/v1/roles/{role_id}', { params: { path: { role_id: id } }, body: changes })),
    );
    if (changes.permissions) rightsChanged();
  };

  return (
    <FormDialog
      title={name === undefined ? t('app.roles.edit') : t('app.editNamed', { name })}
      submit={t('app.save')}
      maxWidth="md"
      reading={together(role, permissions)}
      gone={role.problem?.status === 404 && t('app.roles.gone')}
      codeFields={ROLE_FIELDS}
      notes={adminNotes(t)}
      onClose={props.onClose}
      onSubmit={save}
    >
      {role.data && (
        <>
          <RoleFields role={role.data} permissions={permissions.data ?? []} />
          <Assignments role={role.data} />
          <DeleteRole id={id} name={name ?? ''} onDeleted={props.onDeleted} />
        </>
      )}
    </FormDialog>
  );
}

function DeleteRole(props: { id: string; name: string; onDeleted(name: string): void }) {
  const { t, translator } = useI18n();
  const { library } = useClients();
  const rightsChanged = useRightsChanged();
  const { id, name } = props;
  const done = useDialogDone();
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const remove = async () => {
    setRefusal(null);
    try {
      await unwrap(library.DELETE('/v1/roles/{role_id}', { params: { path: { role_id: id } } }));
      props.onDeleted(name);
      rightsChanged();
      done();
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
    }
  };
  return (
    <DeleteZone
      label={t('app.roles.delete')}
      confirm={t('app.roles.deleteConfirm', { name })}
      refusal={refusal && refusalText(translator, refusal)}
      onDelete={() => void remove()}
    />
  );
}

/** Where a role is assigned, to whom: a group, a member or everyone, in the organization or a workspace. */
function Assignments(props: { role: RoleOut }) {
  const { t } = useI18n();
  const clients = useClients();
  const { library } = clients;
  const { org = '' } = useParams();
  const headingId = useId();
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
    <section aria-labelledby={headingId}>
      <Typography variant="h3" id={headingId} sx={{ mt: 1 }}>
        {t('app.roles.assigned')}
      </Typography>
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
      <Link to={`/o/${org}/admin/assignments`}>{t('app.roles.manage')}</Link>
    </section>
  );
}
