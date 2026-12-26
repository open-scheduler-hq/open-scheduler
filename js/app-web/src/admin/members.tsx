/**
 * The members (`/o/<id>/admin/members`): searched and paged; each with their groups, second factor, last sign-in and
 * state, and marked when they administer the organization, which their row's menu gives and takes away after asking.
 * "Groups" changes a member's groups (a synced group stays as it is, as the server takes the whole list), "Remove"
 * takes them out of the organization after asking. The invitations follow.
 */
import Button from '@mui/material/Button';
import type { Problem } from '@open-scheduler/core';
import { useEffect, useRef, useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import type { MemberOut } from '../api/types';
import { useApi } from '../api/use-api';
import { usePaged } from '../api/use-paged';
import { useI18n } from '../i18n/provider';
import { useShell } from '../products/shell-data';
import { useClients, useSignedIn } from '../session/session';
import { ConfirmButton } from '../ui/confirm-button';
import { Dialog } from '../ui/dialog';
import { Form } from '../ui/form';
import { Hint } from '../ui/hint';
import { Loaded, ShowMore } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { Tag } from '../ui/tag';
import { timeAgo } from '../ui/when';
import { type Administration, administrationOf, administratorRole } from './administrators';
import { Checkboxes, checked } from './checkboxes';
import { Email, Named } from './entry';
import { groupProvider, groupSourceText } from './groups-text';
import { Invitations } from './invitations';
import { useAdminAccess } from './layout';
import { AdminList, focusAfterRow, Lead, RowActions, RowRefusal } from './list';
import {
  type AdminNames,
  everyPage,
  memberName,
  PAGE,
  type RoleAssignmentOut,
  type RoleOut,
  readAdminNames,
  roleName,
} from './names';
import { adminNotes, refusalText, useRereadOnForbidden } from './refusal';
import { SearchBox } from './search';
import { StatusLine } from './status-line';

export const MEMBERS_PAGE = 50;

/** How a member last signed in, in words: the ways the app records, a provider by its name, anything else as it is. */
export function signInHow(
  t: (key: string, values?: Record<string, unknown>) => string,
  how: string,
  providers: readonly { slug: string; name: string }[],
): string {
  if (how.startsWith('oidc:')) {
    const slug = how.slice('oidc:'.length);
    return t('app.members.howProvider', { provider: providers.find((item) => item.slug === slug)?.name ?? slug });
  }
  const known: Record<string, string> = {
    password: 'app.members.howPassword',
    setup: 'app.members.howSetup',
    invitation: 'app.members.howInvitation',
    reset: 'app.members.howReset',
  };
  return known[how] ? t(known[how]) : how;
}

export function MembersPage() {
  const { t, translator, tag, zone } = useI18n();
  const clients = useClients();
  const { app, library } = clients;
  const { session, status } = useSignedIn();
  const access = useAdminAccess();
  const shell = useShell();
  const names = useApi(
    (signal) => readAdminNames(clients, signal, { members: true, groups: true, workspaces: true, roles: true }),
    [clients],
  );
  const [query, setQuery] = useState('');
  const paged = usePaged<MemberOut>(
    (cursor, signal) =>
      unwrap(
        app.GET('/v1/organization/members', {
          params: { query: { limit: MEMBERS_PAGE, ...(query ? { q: query } : {}), ...(cursor ? { cursor } : {}) } },
          signal,
        }),
      ),
    [app, query],
    (member) => member.id,
  );
  useRereadOnForbidden(paged.problem);
  // The roles given for the whole organization, as read and as changed here since.
  const read = useApi(
    async (signal) =>
      (
        await everyPage<RoleAssignmentOut>((cursor) =>
          unwrap(
            library.GET('/v1/role-assignments', {
              params: { query: { tenant_wide: true, limit: PAGE, ...(cursor ? { cursor } : {}) } },
              signal,
            }),
          ),
        )
      ).items,
    [library],
  );
  const [changed, setChanged] = useState<readonly RoleAssignmentOut[] | null>(null);
  const given = changed ?? read.data;
  const adminRole = names.data && administratorRole(names.data.roles);
  const [note, setNote] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<{ id: string; problem: Problem } | null>(null);
  const [editing, setEditing] = useState<MemberOut | null>(null);
  const [focusNext, setFocusNext] = useState<(() => void) | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (!focusNext) return;
    focusNext();
    setFocusNext(null);
  }, [focusNext]);

  const remove = async (member: MemberOut) => {
    setRefusal(null);
    const row = list.current?.querySelector(`tr[data-row="${member.id}"]`) ?? null;
    const moveOn = focusAfterRow(row, statusLine.current);
    try {
      await unwrap(app.DELETE('/v1/organization/members/{user_id}', { params: { path: { user_id: member.id } } }));
      paged.remove(member.id);
      setNote(t('app.members.removed', { name: memberName(member) }));
      setFocusNext(() => moveOn);
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal({ id: member.id, problem: found.problem });
    }
  };

  const act = async (member: MemberOut, run: () => Promise<void>) => {
    setRefusal(null);
    setNote(null);
    try {
      await run();
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal({ id: member.id, problem: found.problem });
    }
  };

  const makeAdmin = (member: MemberOut, role: RoleOut) =>
    act(member, async () => {
      const made = await unwrap(
        library.POST('/v1/role-assignments', {
          body: { role_id: role.id, principal: { kind: 'user', id: member.id }, workspace_id: null },
        }),
      );
      setChanged((before) => [...(before ?? read.data ?? []), made]);
      setNote(t('app.members.madeAdmin', { name: memberName(member) }));
    });

  const takeAdmin = (member: MemberOut, how: Administration) =>
    act(member, async () => {
      for (const { id } of how.own) {
        try {
          await unwrap(
            library.DELETE('/v1/role-assignments/{role_assignment_id}', {
              params: { path: { role_assignment_id: id } },
            }),
          );
        } catch (error) {
          if (problemOf(error).problem.status !== 404) throw error; // taken away already
        }
        setChanged((before) => (before ?? read.data ?? []).filter((item) => item.id !== id));
      }
      const name = memberName(member);
      const keeps = how.groups.length > 0 || how.everyone;
      setNote(keeps ? t('app.members.stillAdmin', { name, ...through(how) }) : t('app.members.tookAdmin', { name }));
      if (member.id !== session.user.id || keeps) return;
      access.reread();
      shell?.reload();
    });

  const groupNames = (ids: readonly string[]) =>
    ids
      .map((id) => names.data?.group(id)?.name)
      .filter(Boolean)
      .join(', ');
  /** The groups that make someone an administrator, for a text; none where it is because everyone is. */
  const through = (how: Administration) => ({
    count: how.everyone ? 0 : how.groups.length,
    groups: groupNames(how.groups),
  });

  const adminEntry = (member: MemberOut) => {
    if (!given || !names.data) return null;
    const name = memberName(member);
    const how = administrationOf(member, given);
    if (how && how.own.length === 0) return null; // the row says where they have it from
    if (how) {
      const keeps = how.groups.length > 0 || how.everyone;
      const self = member.id === session.user.id;
      return (
        <ConfirmButton
          key="take"
          label={t('app.members.takeAdmin')}
          question={
            keeps
              ? t('app.members.keepsAdmin', { name, ...through(how) })
              : t(self ? 'app.members.takeAdminSelf' : 'app.members.takeAdminQuestion', { name })
          }
          confirm={t('app.members.takeAdminConfirm')}
          onConfirm={() => void takeAdmin(member, how)}
        />
      );
    }
    if (!adminRole) return null;
    const role = roleName(t, adminRole, names.data.roles);
    const question = [
      t('app.members.makeAdminQuestion', { name, role }),
      ...(adminRole.permissions.includes('booking.view_private') ? [t('app.members.makeAdminPrivate')] : []),
    ];
    return (
      <ConfirmButton
        key="make"
        label={t('app.members.makeAdmin')}
        question={question.join(' ')}
        confirm={t('app.members.makeAdminConfirm')}
        no={t('app.no')}
        onConfirm={() => void makeAdmin(member, adminRole)}
      />
    );
  };

  return (
    <Page title={t('app.admin.members')}>
      <StatusLine ref={statusLine}>{note}</StatusLine>
      <SearchBox label={t('app.members.search')} onSearch={setQuery} />
      {read.problem && (
        <Lead>
          <Loaded loading={false} problem={read.problem} reload={read.reload}>
            {null}
          </Loaded>
        </Lead>
      )}
      <Loaded loading={paged.loading && !paged.items} problem={paged.problem} reload={paged.reload}>
        <div ref={list}>
          <AdminList
            caption={t('app.admin.members')}
            empty={query ? t('app.members.noneFound') : t('app.members.none')}
            rows={paged.items ?? []}
            rowKey={(member) => member.id}
            columns={[
              {
                key: 'name',
                label: t('app.members.name'),
                cell: (member) => {
                  const how = given ? administrationOf(member, given) : null;
                  const groups = how && groupNames(how.groups);
                  return (
                    <Named>
                      <strong>{memberName(member)}</strong>
                      {member.id === session.user.id && <Tag>{t('app.members.you')}</Tag>}
                      {how && <Tag tone="primary">{t('app.members.administrator')}</Tag>}
                      {member.disabled && <Tag tone="warning">{t('app.members.disabled')}</Tag>}
                      {how && how.own.length === 0 && (how.everyone || groups) && (
                        <Hint sx={{ flexBasis: '100%' }}>
                          {how.everyone ? t('app.members.asEveryone') : t('app.members.throughGroups', through(how))}
                        </Hint>
                      )}
                    </Named>
                  );
                },
              },
              { key: 'email', label: t('app.members.email'), cell: (member) => <Email>{member.email}</Email> },
              { key: 'groups', label: t('app.members.groups'), cell: (member) => groupNames(member.groups) },
              {
                key: 'totp',
                label: t('app.members.secondFactor'),
                cell: (member) => t(member.totp ? 'app.members.on' : 'app.members.off'),
              },
              {
                key: 'last',
                label: t('app.members.lastSignIn'),
                cell: (member) =>
                  member.last_sign_in_at
                    ? t('app.members.lastSignInWhen', {
                        when: timeAgo(member.last_sign_in_at, tag, zone),
                        how: signInHow(t, member.last_sign_in_how ?? '', status.providers),
                      })
                    : t('app.members.never'),
              },
            ]}
            actions={(member) => (
              <>
                <RowActions name={memberName(member)} menu>
                  {adminEntry(member)}
                  <Button
                    disabled={!names.data}
                    onClick={() => {
                      setRefusal(null);
                      setEditing(member);
                    }}
                  >
                    {t('app.members.groups')}
                  </Button>
                  <ConfirmButton
                    label={t('app.members.remove')}
                    confirm={t('app.members.removeConfirm', { name: memberName(member) })}
                    onConfirm={() => void remove(member)}
                  />
                </RowActions>
                {refusal?.id === member.id && <RowRefusal>{refusalText(translator, refusal.problem)}</RowRefusal>}
              </>
            )}
          />
        </div>
        <ShowMore more={paged.more} loading={paged.loading} onMore={paged.showMore} />
      </Loaded>
      {names.data?.cut && <Notice kind="warning">{t('app.admin.namesCut')}</Notice>}
      {editing && names.data && (
        <MemberGroups
          member={editing}
          names={names.data}
          onClose={() => setEditing(null)}
          onSaved={(member) => {
            paged.replace(member);
            setEditing(null);
            setNote(t('app.members.groupsSaved', { name: memberName(member) }));
          }}
        />
      )}
      {names.data ? (
        <Invitations names={names.data} />
      ) : (
        <Loaded loading={names.loading} problem={names.problem} reload={names.reload}>
          {null}
        </Loaded>
      )}
    </Page>
  );
}

/** A member's groups, in a dialog: a synced group shows as it is and goes back to the server unchanged. */
function MemberGroups(props: {
  member: MemberOut;
  names: AdminNames;
  onClose(): void;
  onSaved(member: MemberOut): void;
}) {
  const { t } = useI18n();
  const { app } = useClients();
  const { status } = useSignedIn();
  const { member, names } = props;
  const synced = member.groups.filter((id) => names.group(id)?.synced === true);
  const save = async (data: FormData) => {
    const groups = [...checked(data, 'groups'), ...synced];
    props.onSaved(
      await unwrap(
        app.PATCH('/v1/organization/members/{user_id}', {
          params: { path: { user_id: member.id } },
          body: { groups },
        }),
      ),
    );
  };
  return (
    <Dialog title={t('app.members.groupsOf', { name: memberName(member) })} onClose={props.onClose}>
      <Form
        onSubmit={save}
        submit={t('app.save')}
        notes={adminNotes(t)}
        actions={<Button onClick={props.onClose}>{t('app.cancel')}</Button>}
      >
        <Checkboxes
          name="groups"
          legend={t('app.members.groups')}
          hint={synced.length > 0 ? t('app.members.syncedHint') : undefined}
          empty={t('app.organization.noGroups')}
          defaultValues={member.groups}
          options={names.groups.map((group) => ({
            value: group.id,
            label: group.name,
            disabled: group.synced,
            hint: groupProvider(group, status) === null ? undefined : groupSourceText(t, group, status),
          }))}
        />
      </Form>
    </Dialog>
  );
}
