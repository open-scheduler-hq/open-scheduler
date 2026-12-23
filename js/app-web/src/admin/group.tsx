/**
 * A group (`/o/<id>/admin/groups/<group>`): its name and description, its members (added
 * through the picker and removed, each change saved at once as the whole list of active members: a disabled member
 * leaves the group then, which the page says), the roles given to it, and deleting it. A group a provider syncs keeps
 * its name and members as the provider sets them; its description and roles change here. A group that's gone says so.
 * After a change the focus goes on: to the next member, the picker, or the line saying it's saved.
 */
import type { Problem } from '@open-scheduler/core';
import { useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { GroupOut } from '../api/types';
import { useApi } from '../api/use-api';
import { usePaged } from '../api/use-paged';
import { useI18n } from '../i18n/provider';
import { useClients, useSession } from '../session/session';
import { ConfirmButton } from '../ui/confirm-button';
import { Field, TextAreaField } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded, ShowMore } from '../ui/loaded';
import { Page } from '../ui/page';
import { AssignmentForm } from './assignment-form';
import { GROUP_FIELDS } from './groups';
import { groupProvider } from './groups-text';
import { AdminList, useFocusLater } from './list';
import { type AdminNames, memberName, type RoleAssignmentOut, readAdminNames, roleName, scopeName } from './names';
import { PersonPicker } from './person-picker';
import { adminNotes, refusalText, useRereadOnForbidden } from './refusal';

export const GROUP_ROLES_PAGE = 50;

/** The members a group's PUT takes: those of `ids` not known to be disabled, without `drop`, with `add`. */
export function activeMembers(names: AdminNames, ids: readonly string[], change: { add?: string; drop?: string }) {
  const kept = ids.filter((id) => id !== change.drop && names.member(id)?.disabled !== true);
  return change.add && !kept.includes(change.add) ? [...kept, change.add] : kept;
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
  const known = names.data;
  const group = saved?.id === id ? saved : known?.group(id);

  if (gone || (known && !group)) {
    return (
      <Page title={t('app.admin.groups')}>
        <p>{t('app.groups.gone')}</p>
        <p>
          <Link to={`/o/${org}/admin/groups`}>{t('app.groups.all')}</Link>
        </p>
      </Page>
    );
  }

  return (
    <Page title={group?.name ?? t('app.admin.groups')}>
      <p>
        <Link to={`/o/${org}/admin/groups`}>{t('app.groups.all')}</Link>
      </p>
      <Loaded loading={names.loading && !known} problem={names.problem} reload={names.reload}>
        {known && group && <GroupBody group={group} names={known} onSaved={setSaved} onGone={() => setGone(true)} />}
      </Loaded>
    </Page>
  );
}

function GroupBody(props: { group: GroupOut; names: AdminNames; onSaved(group: GroupOut): void; onGone(): void }) {
  const { t, translator } = useI18n();
  const { app } = useClients();
  const { status } = useSession();
  const { org = '' } = useParams();
  const navigate = useNavigate();
  const { group, names } = props;
  const provider = groupProvider(group, status);
  const [note, setNote] = useState<string | null>(null);
  const [membersRefusal, setMembersRefusal] = useState<Problem | null>(null);
  const [deleteRefusal, setDeleteRefusal] = useState<Problem | null>(null);
  // Those added here whom the page's names don't know yet (they joined after it read them).
  const [picked, setPicked] = useState<ReadonlyMap<string, string>>(new Map());
  const statusLine = useRef<HTMLParagraphElement>(null);
  const membersSection = useRef<HTMLElement>(null);
  const later = useFocusLater();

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
      later(() => statusLine.current?.focus());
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
   * leave with the same change), else of the one before, else the picker. Found once the list is drawn again.
   */
  const focusAfter = (member: string): (() => void) => {
    const order = group.member_ids;
    const at = order.indexOf(member);
    const candidates = [...order.slice(at + 1), ...order.slice(0, at).reverse()];
    return () => {
      const section = membersSection.current;
      const button = candidates
        .map((id) => section?.querySelector<HTMLElement>(`li[data-member="${id}"] button`))
        .find((found) => found);
      (button ?? section?.querySelector<HTMLElement>('input[role="combobox"]'))?.focus();
    };
  };

  const setMembers = async (change: { add?: { id: string; name: string }; drop?: string }) => {
    setMembersRefusal(null);
    setNote(null);
    const name = change.add ? change.add.name : change.drop ? nameOf(change.drop) : '';
    const moveOn = change.drop ? focusAfter(change.drop) : null;
    try {
      const answer = await unwrap(
        app.PUT('/v1/organization/groups/{group_id}/members', {
          params: { path: { group_id: group.id } },
          body: { user_ids: activeMembers(names, group.member_ids, { add: change.add?.id, drop: change.drop }) },
        }),
      );
      const added = change.add;
      if (added) setPicked((before) => new Map(before).set(added.id, added.name));
      props.onSaved(answer);
      setNote(t(change.add ? 'app.groups.memberAdded' : 'app.groups.memberRemoved', { name }));
      if (moveOn) later(moveOn);
    } catch (error) {
      const problem = refusalOf(error);
      if (problem) setMembersRefusal(problem);
    }
  };

  const remove = async () => {
    setDeleteRefusal(null);
    try {
      await unwrap(app.DELETE('/v1/organization/groups/{group_id}', { params: { path: { group_id: group.id } } }));
      navigate(`/o/${org}/admin/groups`);
    } catch (error) {
      const problem = refusalOf(error);
      if (problem) setDeleteRefusal(problem);
    }
  };

  const disabled = group.member_ids.some((member) => names.member(member)?.disabled === true);
  const synced = group.synced;

  return (
    <>
      <p className="list-note" role="status" tabIndex={-1} ref={statusLine}>
        {note}
      </p>
      {synced && <p className="notice">{t('app.groups.syncedNote', { provider: provider ?? group.source })}</p>}
      <Form
        key={`${group.name}\n${group.description}`}
        onSubmit={rename}
        submit={t('app.save')}
        codeFields={GROUP_FIELDS}
        notes={adminNotes(t)}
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
      </Form>
      <section className="admin-section" aria-labelledby="group-members-heading" ref={membersSection}>
        <h2 id="group-members-heading">{t('app.groups.members')}</h2>
        {!synced && disabled && <p className="field-hint">{t('app.groups.disabledNote')}</p>}
        {membersRefusal && (
          <p className="notice problem" role="alert">
            {refusalText(translator, membersRefusal)}
          </p>
        )}
        {group.member_ids.length === 0 ? <p>{t('app.groups.noMembers')}</p> : null}
        <ul className="plain-list group-members" aria-label={t('app.groups.membersOf')}>
          {group.member_ids.map((member) => {
            const known = names.member(member);
            const name = nameOf(member);
            return (
              <li key={member} data-member={member}>
                <strong>{name}</strong>
                {known?.disabled && <span className="tag">{t('app.members.disabled')}</span>}
                {!synced && (
                  <button
                    type="button"
                    className="button group-member-remove"
                    onClick={() => void setMembers({ drop: member })}
                  >
                    {t('app.groups.removeMember', { name })}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
        {!synced && (
          <PersonPicker
            label={t('app.groups.addMember')}
            exclude={new Set(group.member_ids)}
            onPick={(person) => void setMembers({ add: { id: person.id, name: person.display_name } })}
          />
        )}
      </section>
      <GroupRoles group={group} names={names} />
      <section className="admin-section danger-zone" aria-labelledby="delete-group-heading">
        <h2 id="delete-group-heading" className="visually-hidden">
          {t('app.groups.delete')}
        </h2>
        <ConfirmButton
          label={t('app.groups.delete')}
          confirm={t('app.groups.deleteConfirm', { name: group.name })}
          onConfirm={() => void remove()}
        />
        {deleteRefusal && (
          <p className="field-error" role="alert">
            {refusalText(translator, deleteRefusal)}
          </p>
        )}
      </section>
    </>
  );
}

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
  return (
    <section className="admin-section" aria-labelledby="group-roles-heading">
      <h2 id="group-roles-heading">{t('app.groups.roles')}</h2>
      <Loaded loading={paged.loading && !paged.items} problem={paged.problem} reload={paged.reload}>
        <AdminList<RoleAssignmentOut>
          caption={t('app.groups.rolesOf')}
          empty={t('app.groups.noRoles')}
          rows={[
            ...(paged.items ?? []),
            ...added.filter((item) => !paged.items?.some((other) => other.id === item.id)),
          ]}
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
      {giving ? (
        <AssignmentForm
          label={t('app.groups.giveRole')}
          names={names}
          principal={{ kind: 'group', id: group.id }}
          onCancel={() => setGiving(false)}
          onAssigned={(assignment) => {
            setAdded((before) => [...before, assignment]);
            setGiving(false);
          }}
        />
      ) : (
        <div className="admin-toolbar">
          <button type="button" className="button" onClick={() => setGiving(true)}>
            {t('app.groups.giveRole')}
          </button>
          <Link to={`/o/${org}/admin/assignments`}>{t('app.roles.manage')}</Link>
        </div>
      )}
    </section>
  );
}
