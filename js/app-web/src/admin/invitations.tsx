/**
 * The invitations (on the members page): pending and ended ones, each with "New link" (shown
 * once; the old one stops, an ended one is renewed) and "Withdraw"; "Invite someone" makes one in a dialog, with groups
 * set here and roles, emailed when the instance has email, else with its link made at once and shown once over the list.
 */
import Button from '@mui/material/Button';
import type { Problem } from '@open-scheduler/core';
import { useRef, useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import type { InvitationAdminOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients, useSession } from '../session/session';
import { AddButton, useHolds } from '../ui/add-button';
import { ConfirmButton } from '../ui/confirm-button';
import { Field } from '../ui/field';
import { useFocusRow } from '../ui/focus-row';
import { FormDialog } from '../ui/form-dialog';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Tag } from '../ui/tag';
import { Checkboxes, checked } from './checkboxes';
import { Email, Lines, Named } from './entry';
import { groupProvider, groupSourceText, MANUAL } from './groups-text';
import { AdminList, focusAfterRow, Lead, RowActions, RowRefusal, rowIn, useFocusLater } from './list';
import { type AdminNames, memberName, roleName, scopeName } from './names';
import { NewSecret, SECRET } from './new-secret';
import { Part } from './part';
import { adminNotes, refusalText } from './refusal';
import { grantsOf, type RoleGrant, type RoleRow, RoleRows } from './role-rows';
import { StatusLine } from './status-line';

/** Refusals about the address, shown at its field. */
const ADDRESS_FIELDS = { 'invitation.pending': 'email', 'member.exists': 'email' };

/** The link just made, for the admin to pass on; `fromPeople`: joining with it links the account to a person. */
interface Made {
  email: string;
  link: string;
  fromPeople: boolean;
}

export function Invitations(props: { names: AdminNames }) {
  const { t, translator, tag, zone } = useI18n();
  const { app } = useClients();
  const { status } = useSession();
  const { names } = props;
  const state = useApi((signal) => unwrap(app.GET('/v1/organization/invitations', { signal })), [app]);
  const [added, setAdded] = useState<InvitationAdminOut[]>([]);
  const [withdrawn, setWithdrawn] = useState<ReadonlySet<string>>(new Set());
  const [inviting, setInviting] = useState(false);
  const [made, setMade] = useState<Made | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<{ id: string | null; problem: Problem } | null>(null);
  const listArea = useRef<HTMLDivElement>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const later = useFocusLater();
  const focusRow = useFocusRow(added, statusLine);
  const dates = new Intl.DateTimeFormat(tag, { timeZone: zone, dateStyle: 'medium' });

  const server = state.data?.items ?? [];
  const items = [...added.filter((item) => !server.some((other) => other.id === item.id)), ...server].filter(
    (item) => !withdrawn.has(item.id),
  );

  const linkFor = async (invitation: InvitationAdminOut) => {
    const answer = await unwrap(
      app.POST('/v1/organization/invitations/{invitation_id}/link', {
        params: { path: { invitation_id: invitation.id } },
      }),
    );
    return { email: invitation.email, link: answer.link, fromPeople: invitation.from_people };
  };

  const invite = async (body: Invited) => {
    const invitation = await unwrap(app.POST('/v1/organization/invitations', { body }));
    setRefusal(null);
    let link: Made | null = null;
    if (!status.smtp) {
      // It is there now, whatever comes of its link: a refusal shows on the page, where its row has "New link".
      try {
        link = await linkFor(invitation);
      } catch (error) {
        const found = problemOf(error);
        if (!found.handled) setRefusal({ id: null, problem: found.problem });
      }
    }
    setMade(link);
    setNote(status.smtp ? t('app.invitations.emailed', { email: body.email }) : t('app.invitations.noEmail'));
    focusRow(link ? SECRET : invitation.id);
    setAdded((before) => [invitation, ...before]);
  };

  const renew = async (invitation: InvitationAdminOut) => {
    setRefusal(null);
    setNote(null);
    try {
      setMade(await linkFor(invitation));
      state.reload();
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal({ id: invitation.id, problem: found.problem });
    }
  };

  const withdraw = async (invitation: InvitationAdminOut) => {
    setRefusal(null);
    const moveOn = focusAfterRow(rowIn(listArea.current, invitation.id), statusLine.current);
    try {
      await unwrap(
        app.DELETE('/v1/organization/invitations/{invitation_id}', {
          params: { path: { invitation_id: invitation.id } },
        }),
      );
      setWithdrawn((before) => new Set([...before, invitation.id]));
      if (made?.email === invitation.email) setMade(null);
      setNote(t('app.invitations.withdrawn', { email: invitation.email }));
      later(moveOn);
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal({ id: invitation.id, problem: found.problem });
    }
  };

  const grantText = (grant: { role_id: string; workspace_id?: string | null }) => {
    const found = names.role(grant.role_id);
    const role = found ? roleName(t, found, names.roles) : t('app.names.formerRole');
    return grant.workspace_id
      ? t('app.invitations.roleIn', { role, place: scopeName(t, names, grant.workspace_id) })
      : t('app.invitations.roleEverywhere', { role });
  };

  const holds = useHolds(state.data && items);
  const start = (
    <AddButton
      onClick={() => {
        setInviting(true);
        setNote(null);
      }}
    >
      {t('app.invitations.new')}
    </AddButton>
  );
  return (
    <Part title={t('app.invitations.title')} actions={holds && start}>
      <StatusLine ref={statusLine}>{note}</StatusLine>
      {refusal?.id === null && (
        <Lead>
          <Notice kind="error">{refusalText(translator, refusal.problem)}</Notice>
        </Lead>
      )}
      {made && (
        <NewSecret
          label={t('app.invitations.link', { email: made.email })}
          value={made.link}
          note={[
            t('app.invitations.linkShownOnce'),
            ...(made.fromPeople ? [t('app.invitations.linkFromPeople')] : []),
          ].join(' ')}
        />
      )}
      <Loaded loading={state.loading && !state.data} problem={state.problem} reload={state.reload}>
        <div ref={listArea}>
          <AdminList
            caption={t('app.invitations.title')}
            empty={t('app.invitations.none')}
            start={start}
            rows={items}
            rowKey={(item) => item.id}
            columns={[
              {
                key: 'email',
                label: t('app.invitations.email'),
                cell: (item) => (
                  <Named>
                    <strong>
                      <Email>{item.email}</Email>
                    </strong>
                    {item.ended && <Tag tone="warning">{t('app.invitations.ended')}</Tag>}
                  </Named>
                ),
              },
              {
                key: 'groups',
                label: t('app.invitations.groups'),
                room: '5rem',
                cell: (item) => item.groups.map((id) => names.group(id)?.name ?? t('app.names.formerGroup')).join(', '),
              },
              {
                key: 'roles',
                label: t('app.invitations.roles'),
                room: '12rem',
                cell: (item) =>
                  item.roles.length > 0 && (
                    <Lines>
                      {item.roles.map((grant) => (
                        <li key={`${grant.role_id}:${grant.workspace_id ?? ''}`}>{grantText(grant)}</li>
                      ))}
                    </Lines>
                  ),
              },
              {
                key: 'by',
                label: t('app.invitations.invitedBy'),
                room: '5rem',
                cell: (item) => {
                  const by = item.invited_by ? names.member(item.invited_by) : undefined;
                  return by ? memberName(by) : t('app.names.formerMember');
                },
              },
              {
                key: 'ends',
                label: t('app.invitations.ends'),
                room: '5rem',
                cell: (item) => dates.format(new Date(item.ends_at)),
              },
            ]}
            actions={(item) => (
              <>
                <RowActions name={item.email} menu>
                  <Button onClick={() => void renew(item)}>{t('app.invitations.newLink')}</Button>
                  <ConfirmButton
                    label={t('app.invitations.withdraw')}
                    confirm={t('app.invitations.withdrawConfirm')}
                    onConfirm={() => void withdraw(item)}
                  />
                </RowActions>
                {refusal?.id === item.id && <RowRefusal>{refusalText(translator, refusal.problem)}</RowRefusal>}
              </>
            )}
          />
        </div>
      </Loaded>
      {inviting && <InviteDialog names={names} onClose={() => setInviting(false)} onInvite={invite} />}
    </Part>
  );
}

/** What an invitation is made from. */
interface Invited {
  email: string;
  groups: string[];
  roles: RoleGrant[];
}

/** Whom to invite, the groups they join and the roles they get. */
function InviteDialog(props: { names: AdminNames; onClose(): void; onInvite(invited: Invited): Promise<void> }) {
  const { t } = useI18n();
  const { status } = useSession();
  const { names } = props;
  const [grants, setGrants] = useState<RoleRow[]>([]);
  return (
    <FormDialog
      title={t('app.invitations.new')}
      submit={t('app.invitations.invite')}
      notes={adminNotes(t)}
      codeFields={ADDRESS_FIELDS}
      onClose={props.onClose}
      onSubmit={(data) =>
        props.onInvite({
          email: String(data.get('email') ?? '').trim(),
          groups: checked(data, 'groups'),
          roles: grantsOf(grants),
        })
      }
    >
      <Field name="email" label={t('app.invitations.email')} type="email" required autoComplete="off" />
      <Checkboxes
        name="groups"
        legend={t('app.invitations.groups')}
        empty={t('app.organization.noGroups')}
        defaultValues={[]}
        options={names.groups.map((group) => ({
          value: group.id,
          label: group.name,
          disabled: group.source !== MANUAL,
          hint: groupProvider(group, status) === null ? undefined : groupSourceText(t, group, status),
        }))}
      />
      <RoleRows names={names} value={grants} onChange={setGrants} />
    </FormDialog>
  );
}
