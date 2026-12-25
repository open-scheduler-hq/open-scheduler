/**
 * The invitations (on the members page): pending and ended ones, each with "New link" (shown
 * once; the old one stops, an ended one is renewed) and "Withdraw"; "Invite someone" makes one with groups set here
 * and roles, emailed when the instance has email, else with its link made at once and shown once.
 */
import Button from '@mui/material/Button';
import type { Problem } from '@open-scheduler/core';
import { useRef, useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import type { InvitationAdminOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients, useSession } from '../session/session';
import { ConfirmButton } from '../ui/confirm-button';
import { Field } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Tag } from '../ui/tag';
import { AddTo } from './add-to';
import { Checkboxes, checked } from './checkboxes';
import { Email, Lines, Named } from './entry';
import { groupProvider, groupSourceText, MANUAL } from './groups-text';
import { AdminList, focusAfterRow, Lead, RowActions, RowRefusal, rowIn, useFocusLater } from './list';
import { type AdminNames, memberName, roleName, scopeName } from './names';
import { NewCard } from './new-card';
import { NewSecret } from './new-secret';
import { Part } from './part';
import { adminNotes, refusalText } from './refusal';
import { grantsOf, type RoleRow, RoleRows } from './role-rows';
import { StatusLine } from './status-line';

/** Refusals about the address, shown at its field. */
const ADDRESS_FIELDS = { 'invitation.pending': 'email', 'member.exists': 'email' };

export function Invitations(props: { names: AdminNames }) {
  const { t, translator, tag, zone } = useI18n();
  const { app } = useClients();
  const { status } = useSession();
  const { names } = props;
  const state = useApi((signal) => unwrap(app.GET('/v1/organization/invitations', { signal })), [app]);
  const [added, setAdded] = useState<InvitationAdminOut[]>([]);
  const [withdrawn, setWithdrawn] = useState<ReadonlySet<string>>(new Set());
  const [inviting, setInviting] = useState(false);
  const [grants, setGrants] = useState<RoleRow[]>([]);
  const [made, setMade] = useState<{ email: string; link: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<{ id: string | null; problem: Problem } | null>(null);
  const listArea = useRef<HTMLDivElement>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const later = useFocusLater();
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
    setMade({ email: invitation.email, link: answer.link });
  };

  const invite = async (data: FormData) => {
    const email = String(data.get('email') ?? '').trim();
    const body = { email, groups: checked(data, 'groups'), roles: grantsOf(grants) };
    const invitation = await unwrap(app.POST('/v1/organization/invitations', { body }));
    setAdded((before) => [invitation, ...before]);
    setInviting(false);
    setGrants([]);
    setRefusal(null);
    if (status.smtp) {
      setMade(null);
      setNote(t('app.invitations.emailed', { email }));
      return;
    }
    setNote(t('app.invitations.noEmail'));
    try {
      await linkFor(invitation);
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal({ id: null, problem: found.problem });
    }
  };

  const renew = async (invitation: InvitationAdminOut) => {
    setRefusal(null);
    setNote(null);
    try {
      await linkFor(invitation);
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

  return (
    <Part title={t('app.invitations.title')}>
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
          note={t('app.invitations.linkShownOnce')}
        />
      )}
      {inviting && (
        <NewCard>
          <Form
            onSubmit={invite}
            submit={t('app.invitations.invite')}
            notes={adminNotes(t)}
            codeFields={ADDRESS_FIELDS}
            actions={
              <Button
                onClick={() => {
                  setInviting(false);
                  setGrants([]);
                }}
              >
                {t('app.cancel')}
              </Button>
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
          </Form>
        </NewCard>
      )}
      <Loaded loading={state.loading && !state.data} problem={state.problem} reload={state.reload}>
        <AddTo
          none={state.data !== undefined && items.length === 0}
          nothing={t('app.invitations.none')}
          start={
            !inviting && (
              <Button
                variant="contained"
                color="primary"
                onClick={() => {
                  setInviting(true);
                  setNote(null);
                }}
              >
                {t('app.invitations.new')}
              </Button>
            )
          }
        >
          <div ref={listArea}>
            <AdminList
              caption={t('app.invitations.title')}
              empty={t('app.invitations.none')}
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
                  cell: (item) =>
                    item.groups.map((id) => names.group(id)?.name ?? t('app.names.formerGroup')).join(', '),
                },
                {
                  key: 'roles',
                  label: t('app.invitations.roles'),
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
                  cell: (item) => {
                    const by = item.invited_by ? names.member(item.invited_by) : undefined;
                    return by ? memberName(by) : t('app.names.formerMember');
                  },
                },
                {
                  key: 'ends',
                  label: t('app.invitations.ends'),
                  cell: (item) => dates.format(new Date(item.ends_at)),
                },
              ]}
              actions={(item) => (
                <>
                  <RowActions name={item.email}>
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
        </AddTo>
      </Loaded>
    </Part>
  );
}
