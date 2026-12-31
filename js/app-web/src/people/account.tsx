/**
 * A person's account (M10 spec §4.2): the linked one by name, unlinking (the account can still sign in: Members is
 * where that ends, one link away for an administrator), linking to one picked by name in a dialog, the warnings
 * (the Email isn't the account's verified one; an account with this Email is linked to another person), and for those
 * who may invite people, the pending invitation (withdrawn here) or "Invite". Accounts are named through the library's
 * principals, which needs `principals.search`: someone without it reads "an account" and gets no picker. An account
 * id is never shown.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Typography from '@mui/material/Typography';
import type { Problem } from '@open-scheduler/core';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { PickedPerson } from '../admin/picked-person';
import { formProblem } from '../admin/refusal';
import { problemOf, unwrap } from '../api/problems';
import type { PeopleInvitationOut, Person } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useShell } from '../products/shell-data';
import { useClients, useSession } from '../session/session';
import { Actions } from '../ui/actions';
import { FormDialog } from '../ui/form-dialog';
import { Notice } from '../ui/notice';
import { type Invited, invitePeople } from './invite';
import { Part } from './parts';

/** Whether the answer says the caller can't name or find accounts. */
function cantSearch(problem: Problem | null): boolean {
  return problem?.status === 403 || problem?.status === 501;
}

/** What stands, and at its right what can be done about it. */
function Stands(props: { children: ReactNode; action?: ReactNode }) {
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 16px' }}>
      <Box component="span" sx={{ flex: '1 1 14rem', minWidth: 0, overflowWrap: 'anywhere' }}>
        {props.children}
      </Box>
      {props.action}
    </Box>
  );
}

export function AccountSection(props: {
  person: Person;
  manage: boolean;
  invite: boolean;
  pending: PeopleInvitationOut | null;
  onChanged(person: Person): void;
  onInvitations(): void;
}) {
  const { t, tag, translator } = useI18n();
  const { library, app, products } = useClients();
  const { status } = useSession();
  const { person } = props;
  const [problem, setProblem] = useState<Problem | null>(null);
  const [note, setNote] = useState<{ text: string; done: boolean; members?: boolean } | null>(null);
  const { org = '' } = useParams();
  const admin = useShell()?.tenantAdmin === true;
  const [picking, setPicking] = useState(false);
  const [blind, setBlind] = useState(false); // the principals answered 403 or 501
  const ids = [person.user_id, person.link_conflict_user_id].filter((id): id is string => !!id);
  const names = useApi(
    async (signal) => {
      if (ids.length === 0) return new Map<string, string>();
      try {
        const found = await unwrap(
          library.GET('/v1/principals', {
            params: { query: { principal: ids.map((id) => `user:${id}`) } },
            signal,
          }),
        );
        return new Map(found.filter((item) => item.known).map((item) => [item.id, item.name]));
      } catch (error) {
        if (cantSearch(problemOf(error).problem)) setBlind(true);
        return new Map<string, string>();
      }
    },
    [library, ids.join(',')],
  );
  const nameOf = (id: string) => names.data?.get(id) ?? null;
  // The button that was pressed goes with the link: the focus goes to what was done.
  const unlinked = useRef<HTMLDivElement>(null);
  const said = note?.members === true;
  useEffect(() => {
    if (said) unlinked.current?.focus();
  }, [said]);

  const act = async (run: () => Promise<void>) => {
    setProblem(null);
    setNote(null);
    try {
      await run();
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setProblem(found.problem);
    }
  };
  const unlink = () =>
    act(async () => {
      props.onChanged(
        await unwrap(
          products.POST('/v1/plugins/products/people/{person_id}/unlink', {
            params: { path: { person_id: person.id } },
          }),
        ),
      );
      setNote({ text: t('app.people.unlinked'), done: true, members: true });
    });
  const link = async (data: FormData) => {
    const userId = String(data.get('user_id') ?? '');
    if (!userId) throw formProblem([{ path: ['user_id'], code: 'app.people.accountNeeded' }]);
    const next = await unwrap(
      products.POST('/v1/plugins/products/people/{person_id}/link', {
        params: { path: { person_id: person.id } },
        body: { user_id: userId },
      }),
    );
    setProblem(null);
    setNote(null);
    props.onChanged(next);
  };
  const invite = () =>
    act(async () => {
      const answer: Invited = await invitePeople(app, [person.id]);
      if (answer.problem) setProblem(answer.problem);
      else if (answer.invited.length > 0) {
        const byHand = status.smtp === false;
        const text = [t('app.people.invitedOne'), ...(byHand ? [t('app.people.noEmail')] : [])].join(' ');
        setNote({ text, done: true, ...(byHand ? { members: true } : {}) });
      }
      for (const skipped of answer.skipped) {
        const text =
          skipped.reason === 'limit'
            ? t('app.people.limit', { count: 1 })
            : t(`app.people.skip.${skipped.reason}`, { name: person.name });
        setNote({ text, done: false });
      }
      props.onInvitations();
    });
  const withdraw = (invitation: PeopleInvitationOut) =>
    act(async () => {
      try {
        await unwrap(
          app.DELETE('/v1/organization/people-invitations/{invitation_id}', {
            params: { path: { invitation_id: invitation.id } },
          }),
        );
      } catch (error) {
        if (problemOf(error).problem?.code !== 'invitation.not_found') throw error;
        setNote({ text: t('app.people.alreadyAnswered'), done: false });
      }
      props.onInvitations();
    });

  const linking = !person.user_id && props.manage && !blind;
  const inviting = !person.user_id && props.invite && !person.former;
  const linkedName = person.user_id ? nameOf(person.user_id) : null;
  const conflictName = person.link_conflict_user_id ? nameOf(person.link_conflict_user_id) : null;
  const day = new Intl.DateTimeFormat(tag, { dateStyle: 'medium' });
  return (
    <Part aria-labelledby="person-account">
      <Typography variant="h2" id="person-account" sx={{ mb: 1.5 }}>
        {t('app.people.accountTitle')}
      </Typography>
      <Card sx={{ display: 'grid', gap: 2, p: 2.5 }}>
        <Stands
          action={
            person.user_id && props.manage && <Button onClick={() => void unlink()}>{t('app.people.unlink')}</Button>
          }
        >
          {!person.user_id
            ? t('app.people.noAccount')
            : linkedName
              ? t('app.people.linkedTo', { name: linkedName })
              : t('app.people.linkedToAn')}
        </Stands>
        {person.email_differs === true && <Notice kind="warning">{t('app.people.emailDiffers')}</Notice>}
        {person.email_unverified === true && (
          <Notice kind="info">{t('app.people.emailUnverified', { sends: status.smtp ? 'yes' : 'no' })}</Notice>
        )}
        {person.link_conflict_user_id && (
          <Notice kind="warning">
            {t('app.people.linkConflict', { name: conflictName ?? t('app.people.anAccount') })}
          </Notice>
        )}
        {inviting && props.pending && (
          <Stands
            action={
              <Button onClick={() => props.pending && void withdraw(props.pending)}>{t('app.people.withdraw')}</Button>
            }
          >
            {t('app.people.pendingSince', { when: day.format(new Date(props.pending.created_at)) })}
          </Stands>
        )}
        {(linking || (inviting && !props.pending)) && (
          <Actions>
            {linking && <Button onClick={() => setPicking(true)}>{t('app.people.linkAccount')}</Button>}
            {inviting && !props.pending && <Button onClick={() => void invite()}>{t('app.people.inviteOne')}</Button>}
          </Actions>
        )}
        {note && (
          <Notice
            kind={note.done ? 'success' : 'info'}
            role="status"
            // Only what gets the focus can take it: a status that can isn't read out by itself (ui/notice.tsx).
            {...(note.members ? { ref: unlinked, tabIndex: -1 } : {})}
          >
            {note.text}
            {note.members && admin && (
              <>
                {' '}
                <Link to={`/o/${encodeURIComponent(org)}/admin/members`}>{t('app.people.openMembers')}</Link>
              </>
            )}
          </Notice>
        )}
        {problem && <Notice kind="error">{translator.formatProblem(problem)}</Notice>}
      </Card>
      {picking && (
        <FormDialog
          title={t('app.people.linkAccount')}
          submit={t('app.people.link')}
          codeFields={{ 'products.account_linked': 'user_id' }}
          onSubmit={link}
          onClose={() => setPicking(false)}
        >
          <PickedPerson
            name="user_id"
            label={t('app.people.accountPick')}
            other={t('app.people.accountOther')}
            search={async (q, signal) => {
              try {
                const found = await unwrap(
                  library.GET('/v1/principals', { params: { query: { query: q, kind: ['user'] } }, signal }),
                );
                return { people: found.map((item) => ({ id: item.id, display_name: item.name })), more: false };
              } catch (error) {
                if (cantSearch(problemOf(error).problem)) setBlind(true);
                throw error;
              }
            }}
          />
        </FormDialog>
      )}
    </Part>
  );
}
