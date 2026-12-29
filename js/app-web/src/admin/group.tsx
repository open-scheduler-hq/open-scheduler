/**
 * A group (`/o/<id>/admin/groups/<group>`): its name and description, which "Edit" changes in a dialog; its members
 * (several added at a time in a dialog, or removed one by one, each change saved at once as the whole list of active
 * members: a disabled member leaves the group then, which the page says); the roles given to it, and deleting it. A
 * group a provider syncs keeps its name and members as the provider sets them; its description and roles change here. A
 * group that's gone says so. After a change the focus goes on: to the members added, the next member, or the line that
 * says what was done.
 */
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import type { Problem } from '@open-scheduler/core';
import { useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { GroupOut, PersonOut } from '../api/types';
import { useApi } from '../api/use-api';
import { usePaged } from '../api/use-paged';
import { useI18n } from '../i18n/provider';
import { Rows } from '../reads/rows';
import { useClients, useSession } from '../session/session';
import { AddButton, useHolds } from '../ui/add-button';
import { BackLink } from '../ui/back-link';
import { Empty } from '../ui/empty';
import { Field, TextAreaField } from '../ui/field';
import { useFocusRow } from '../ui/focus-row';
import { FormDialog } from '../ui/form-dialog';
import { Hint } from '../ui/hint';
import { Loaded, ShowMore } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { Tag } from '../ui/tag';
import { AddMembers } from './add-members';
import { AssignmentForm } from './assignment-form';
import { DeleteZone } from './delete-zone';
import { Named } from './entry';
import { GROUP_FIELDS } from './groups';
import { groupProvider } from './groups-text';
import { AdminList, useFocusLater } from './list';
import { type AdminNames, memberName, type RoleAssignmentOut, readAdminNames, roleName, scopeName } from './names';
import { Part } from './part';
import { adminNotes, refusalText, useRereadOnForbidden } from './refusal';
import { useRightsChanged } from './rights';
import { StatusLine } from './status-line';

export const GROUP_ROLES_PAGE = 50;

/** The members a group's PUT takes: those of `ids` not known to be disabled, without `drop`, with those of `add`. */
export function activeMembers(
  names: AdminNames,
  ids: readonly string[],
  change: { add?: readonly string[]; drop?: string },
): string[] {
  const kept = ids.filter((id) => id !== change.drop && names.member(id)?.disabled !== true);
  return [...new Set([...kept, ...(change.add ?? [])])];
}

export function GroupPage() {
  const { t } = useI18n();
  const clients = useClients();
  const { org = '', group: id = '' } = useParams();
  const names = useApi(
    (signal) => readAdminNames(clients, signal, { members: true, groups: true, workspaces: true, roles: true }),
    [clients],
  );
  useRereadOnForbidden(names.problem);
  const [saved, setSaved] = useState<GroupOut | null>(null);
  const [gone, setGone] = useState(false);
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const known = names.data;
  const group = saved?.id === id ? saved : known?.group(id);

  if (gone || (known && !group)) {
    return (
      <Page title={t('app.admin.groups')}>
        <BackLink to={`/o/${org}/admin/groups`}>{t('app.groups.all')}</BackLink>
        <p>{t('app.groups.gone')}</p>
      </Page>
    );
  }

  return (
    <Page
      title={group?.name ?? t('app.admin.groups')}
      subtitle={group?.description}
      actions={
        group && (
          <Button
            onClick={() => {
              setEditing(true);
              setNote(null);
            }}
          >
            {t('app.groups.edit')}
          </Button>
        )
      }
    >
      <BackLink to={`/o/${org}/admin/groups`}>{t('app.groups.all')}</BackLink>
      <Loaded loading={names.loading && !known} problem={names.problem} reload={names.reload}>
        {known && group && (
          <GroupBody
            group={group}
            names={known}
            note={note}
            say={setNote}
            editing={editing}
            onEdited={() => setEditing(false)}
            onSaved={setSaved}
            onGone={() => setGone(true)}
          />
        )}
      </Loaded>
    </Page>
  );
}

function GroupBody(props: {
  group: GroupOut;
  names: AdminNames;
  /** What was done last, over everything else. */
  note: string | null;
  say(note: string | null): void;
  /** The dialog with its name and description is open. */
  editing: boolean;
  onEdited(): void;
  onSaved(group: GroupOut): void;
  onGone(): void;
}) {
  const { t, translator, tag } = useI18n();
  const { app } = useClients();
  const { status } = useSession();
  const { org = '' } = useParams();
  const navigate = useNavigate();
  const rightsChanged = useRightsChanged();
  const { group, names, note, say: setNote } = props;
  const provider = groupProvider(group, status);
  const [adding, setAdding] = useState(false);
  const [membersRefusal, setMembersRefusal] = useState<Problem | null>(null);
  const [deleteRefusal, setDeleteRefusal] = useState<Problem | null>(null);
  // Those added here whom the page's names don't know yet (they joined after it read them).
  const [picked, setPicked] = useState<ReadonlyMap<string, string>>(new Map());
  const statusLine = useRef<HTMLParagraphElement>(null);
  const membersArea = useRef<HTMLDivElement>(null);
  const later = useFocusLater();
  const focusMember = useFocusRow(group, statusLine);

  const nameOf = (id: string) => {
    const known = names.member(id);
    return known ? memberName(known) : (picked.get(id) ?? t('app.names.formerMember'));
  };

  /** A refusal, or null when it was the group being gone (the page says so) or the connection's to show. */
  const refusalOf = (error: unknown): Problem | null => {
    const found = problemOf(error);
    if (found.handled) return null;
    if (found.problem.status === 404) {
      props.onGone();
      return null;
    }
    return found.problem;
  };

  const rename = async (data: FormData) => {
    const changes: { name?: string; description?: string } = {};
    const name = String(data.get('name') ?? '').trim();
    const description = String(data.get('description') ?? '').trim();
    if (name !== group.name) changes.name = name;
    if (description !== group.description) changes.description = description;
    if (Object.keys(changes).length === 0) {
      setNote(t('app.admin.unchanged'));
      return;
    }
    try {
      props.onSaved(
        await unwrap(
          app.PATCH('/v1/organization/groups/{group_id}', { params: { path: { group_id: group.id } }, body: changes }),
        ),
      );
      setNote(t('app.admin.saved'));
    } catch (error) {
      if (problemOf(error).problem.status === 404) {
        props.onGone();
        return;
      }
      throw error;
    }
  };

  /**
   * Where the focus goes when `member` leaves the list: the button of the next member still listed (disabled ones
   * leave with the same change), else of the one before, else the line that says so. Found once the list is drawn
   * again.
   */
  const focusAfter = (member: string): (() => void) => {
    const order = group.member_ids;
    const at = order.indexOf(member);
    const candidates = [...order.slice(at + 1), ...order.slice(0, at).reverse()];
    return () => {
      const section = membersArea.current;
      const button = candidates
        .map((id) => section?.querySelector<HTMLElement>(`li[data-row="${id}"] button`))
        .find((found) => found);
      (button ?? statusLine.current)?.focus();
    };
  };

  const setMembers = (change: Parameters<typeof activeMembers>[2]) =>
    unwrap(
      app.PUT('/v1/organization/groups/{group_id}/members', {
        params: { path: { group_id: group.id } },
        body: { user_ids: activeMembers(names, group.member_ids, change) },
      }),
    );

  const addMembers = async (people: readonly PersonOut[]) => {
    try {
      const answer = await setMembers({ add: people.map((person) => person.id) });
      setPicked((before) => new Map([...before, ...people.map((one) => [one.id, one.display_name] as const)]));
      setMembersRefusal(null);
      const list = new Intl.ListFormat(tag, { type: 'conjunction' }).format(people.map((one) => one.display_name));
      setNote(t('app.groups.membersAdded', { count: people.length, names: list }));
      focusMember(people[0]?.id ?? '');
      props.onSaved(answer);
      rightsChanged();
    } catch (error) {
      if (problemOf(error).problem.status !== 404) throw error;
      props.onGone();
    }
  };

  const removeMember = async (member: string) => {
    setMembersRefusal(null);
    setNote(null);
    const moveOn = focusAfter(member);
    try {
      props.onSaved(await setMembers({ drop: member }));
      rightsChanged();
      setNote(t('app.groups.memberRemoved', { name: nameOf(member) }));
      later(moveOn);
    } catch (error) {
      const problem = refusalOf(error);
      if (problem) setMembersRefusal(problem);
    }
  };

  const remove = async () => {
    setDeleteRefusal(null);
    try {
      await unwrap(app.DELETE('/v1/organization/groups/{group_id}', { params: { path: { group_id: group.id } } }));
      rightsChanged();
      navigate(`/o/${org}/admin/groups`);
    } catch (error) {
      const problem = refusalOf(error);
      if (problem) setDeleteRefusal(problem);
    }
  };

  const disabled = group.member_ids.some((member) => names.member(member)?.disabled === true);
  const synced = group.synced;
  const add = !synced && (
    <AddButton
      onClick={() => {
        setAdding(true);
        setNote(null);
      }}
    >
      {t('app.groups.addMembers')}
    </AddButton>
  );
  const holds = group.member_ids.length > 0;

  return (
    <>
      <StatusLine ref={statusLine}>{note}</StatusLine>
      {synced && (
        <Above>
          <Notice kind="info">{t('app.groups.syncedNote', { provider: provider ?? group.source })}</Notice>
        </Above>
      )}
      <Part title={t('app.groups.members')} actions={holds && add}>
        <Members ref={membersArea}>
          {!synced && disabled && <Hint>{t('app.groups.disabledNote')}</Hint>}
          {membersRefusal && <Notice kind="error">{refusalText(translator, membersRefusal)}</Notice>}
          {!holds ? (
            <Empty title={t('app.groups.noMembers')} action={add} />
          ) : (
            <Rows aria-label={t('app.groups.membersOf')}>
              {group.member_ids.map((member) => {
                const name = nameOf(member);
                return (
                  <li key={member} data-row={member}>
                    <Named>
                      <strong>{name}</strong>
                      {names.member(member)?.disabled && <Tag tone="warning">{t('app.members.disabled')}</Tag>}
                    </Named>
                    {!synced && (
                      <Button onClick={() => void removeMember(member)}>
                        {t('app.groups.removeMember', { name })}
                      </Button>
                    )}
                  </li>
                );
              })}
            </Rows>
          )}
        </Members>
      </Part>
      <GroupRoles group={group} names={names} />
      <DeleteZone
        label={t('app.groups.delete')}
        confirm={t('app.groups.deleteConfirm', { name: group.name })}
        question={t('app.groups.deleteQuestion')}
        refusal={deleteRefusal && refusalText(translator, deleteRefusal)}
        onDelete={() => void remove()}
      />
      {adding && <AddMembers members={group.member_ids} onClose={() => setAdding(false)} onAdd={addMembers} />}
      {props.editing && (
        <FormDialog
          title={t('app.editNamed', { name: group.name })}
          submit={t('app.save')}
          codeFields={GROUP_FIELDS}
          notes={adminNotes(t)}
          onClose={props.onEdited}
          onSubmit={rename}
        >
          <Field
            name="name"
            label={t('app.groups.name')}
            required
            autoComplete="off"
            readOnly={synced}
            defaultValue={group.name}
          />
          <TextAreaField
            name="description"
            label={t('app.groups.description')}
            rows={2}
            defaultValue={group.description}
          />
        </FormDialog>
      )}
    </>
  );
}

const Above = styled('div')({ marginBottom: 20 });

/** The members: a line for each, its button at the right. */
const Members = styled('div')({
  display: 'grid',
  gap: 14,
  '& li': { justifyContent: 'space-between' },
  '& li strong': { overflowWrap: 'anywhere' },
});

/** The roles given to a group, and giving one. */
function GroupRoles(props: { group: GroupOut; names: AdminNames }) {
  const { t } = useI18n();
  const { library } = useClients();
  const { org = '' } = useParams();
  const { group, names } = props;
  const [giving, setGiving] = useState(false);
  const [added, setAdded] = useState<RoleAssignmentOut[]>([]);
  const paged = usePaged<RoleAssignmentOut>(
    (cursor, signal) =>
      unwrap(
        library.GET('/v1/role-assignments', {
          params: {
            query: {
              principal_kind: 'group',
              principal_id: group.id,
              limit: GROUP_ROLES_PAGE,
              ...(cursor ? { cursor } : {}),
            },
          },
          signal,
        }),
      ),
    [library, group.id],
    (assignment) => assignment.id,
  );
  const [note, setNote] = useState<string | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const focusRow = useFocusRow(added, statusLine);
  const rightsChanged = useRightsChanged();
  const given = [
    ...(paged.items ?? []),
    ...added.filter((item) => !paged.items?.some((other) => other.id === item.id)),
  ];
  const holds = useHolds(paged.items && given);
  const start = (
    <Button
      onClick={() => {
        setGiving(true);
        setNote(null);
      }}
    >
      {t('app.groups.giveRole')}
    </Button>
  );
  return (
    <Part title={t('app.groups.roles')} actions={holds && start}>
      <StatusLine ref={statusLine}>{note}</StatusLine>
      <Loaded loading={paged.loading && !paged.items} problem={paged.problem} reload={paged.reload}>
        <AdminList<RoleAssignmentOut>
          caption={t('app.groups.rolesOf')}
          empty={t('app.groups.noRoles')}
          start={start}
          rows={given}
          rowKey={(assignment) => assignment.id}
          columns={[
            {
              key: 'role',
              label: t('app.assignments.role'),
              cell: (assignment) => {
                const role = names.role(assignment.role_id) ?? assignment.role;
                return role ? roleName(t, role, names.roles) : t('app.names.formerRole');
              },
            },
            {
              key: 'where',
              label: t('app.assignments.where'),
              cell: (assignment) => scopeName(t, names, assignment.workspace_id),
            },
          ]}
        />
        <ShowMore more={paged.more} loading={paged.loading} onMore={paged.showMore} />
      </Loaded>
      <p>
        <Link to={`/o/${org}/admin/assignments`}>{t('app.roles.manage')}</Link>
      </p>
      {giving && (
        <AssignmentForm
          title={t('app.groups.giveRole')}
          names={names}
          principal={{ kind: 'group', id: group.id }}
          onClose={() => setGiving(false)}
          onAssigned={(assignment) => {
            focusRow(assignment.id);
            setAdded((before) => [...before, assignment]);
            setNote(t('app.assignments.added'));
            rightsChanged();
          }}
        />
      )}
    </Part>
  );
}
