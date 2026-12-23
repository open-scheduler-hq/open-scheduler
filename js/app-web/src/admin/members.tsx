/**
 * The members (`/o/<id>/admin/members`): searched and paged; each with their groups, second
 * factor, last sign-in and state; "Groups" changes a member's groups (a synced group stays as it is, as the server
 * takes the whole list), "Remove" takes them out of the organization after asking. The invitations follow.
 */
import type { Problem } from '@open-scheduler/core';
import { useEffect, useRef, useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import type { MemberOut } from '../api/types';
import { useApi } from '../api/use-api';
import { usePaged } from '../api/use-paged';
import { useI18n } from '../i18n/provider';
import { useClients, useSignedIn } from '../session/session';
import { ConfirmButton } from '../ui/confirm-button';
import { Dialog } from '../ui/dialog';
import { Form } from '../ui/form';
import { Loaded, ShowMore } from '../ui/loaded';
import { Page } from '../ui/page';
import { timeAgo } from '../ui/when';
import { Checkboxes, checked } from './checkboxes';
import { groupProvider, groupSourceText } from './groups-text';
import { Invitations } from './invitations';
import { AdminList, focusAfterRow, RowActions } from './list';
import { type AdminNames, memberName, readAdminNames } from './names';
import { adminNotes, refusalText, useRereadOnForbidden } from './refusal';
import { SearchBox } from './search';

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
  const { app } = clients;
  const { session, status } = useSignedIn();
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

  const groupNames = (member: MemberOut) =>
    names.data
      ? member.groups
          .map((id) => names.data?.group(id)?.name)
          .filter(Boolean)
          .join(', ')
      : '';

  return (
    <Page title={t('app.admin.members')}>
      <p className="list-note" role="status" tabIndex={-1} ref={statusLine}>
        {note}
      </p>
      <SearchBox label={t('app.members.search')} onSearch={setQuery} />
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
                cell: (member) => (
                  <>
                    <strong>{memberName(member)}</strong>
                    {member.id === session.user.id && <span className="tag">{t('app.members.you')}</span>}
                    {member.disabled && <span className="tag">{t('app.members.disabled')}</span>}
                  </>
                ),
              },
              { key: 'email', label: t('app.members.email'), cell: (member) => member.email },
              { key: 'groups', label: t('app.members.groups'), cell: groupNames },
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
                <RowActions name={memberName(member)}>
                  <button
                    type="button"
                    className="button"
                    disabled={!names.data}
                    onClick={() => {
                      setRefusal(null);
                      setEditing(member);
                    }}
                  >
                    {t('app.members.groups')}
                  </button>
                  <ConfirmButton
                    label={t('app.members.remove')}
                    confirm={t('app.members.removeConfirm', { name: memberName(member) })}
                    onConfirm={() => void remove(member)}
                  />
                </RowActions>
                {refusal?.id === member.id && (
                  <p className="field-error" role="alert">
                    {refusalText(translator, refusal.problem)}
                  </p>
                )}
              </>
            )}
          />
        </div>
        <ShowMore more={paged.more} loading={paged.loading} onMore={paged.showMore} />
      </Loaded>
      {names.data?.cut && <p className="notice">{t('app.admin.namesCut')}</p>}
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
        actions={
          <button type="button" className="button" onClick={props.onClose}>
            {t('app.cancel')}
          </button>
        }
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
