/**
 * A person's account (M10 spec §4.2): the linked one by name, unlinking, linking to one picked by name, the warnings
 * (the Email isn't the account's verified one; an account with this Email is linked to another person), and for those
 * who may invite people, the pending invitation (withdrawn here) or "Invite". Accounts are named through the library's
 * principals, which needs `principals.search`: someone without it reads "an account" and gets no picker. An account
 * id is never shown.
 */
import type { Problem } from '@open-scheduler/core';
import { useState } from 'react';
import { PersonPicker } from '../admin/person-picker';
import { problemOf, unwrap } from '../api/problems';
import type { PeopleInvitationOut, Person } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { type Invited, invitePeople } from './invite';

/** Whether the answer says the caller can't name or find accounts. */
function cantSearch(problem: Problem | null): boolean {
  return problem?.status === 403 || problem?.status === 501;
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
  const { person } = props;
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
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

  const act = async (run: () => Promise<void>) => {
    setProblem(null);
    setNote(null);
    try {
      await run();
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setProblem(translator.formatProblem(found.problem));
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
    });
  const link = (userId: string) =>
    act(async () => {
      props.onChanged(
        await unwrap(
          products.POST('/v1/plugins/products/people/{person_id}/link', {
            params: { path: { person_id: person.id } },
            body: { user_id: userId },
          }),
        ),
      );
      setPicking(false);
    });
  const invite = () =>
    act(async () => {
      const answer: Invited = await invitePeople(app, [person.id]);
      if (answer.problem) setProblem(translator.formatProblem(answer.problem));
      else if (answer.invited.length > 0) setNote(t('app.people.invitedOne'));
      for (const skipped of answer.skipped) {
        setNote(
          skipped.reason === 'limit'
            ? t('app.people.limit', { count: 1 })
            : t(`app.people.skip.${skipped.reason}`, { name: person.name }),
        );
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
        setNote(t('app.people.alreadyAnswered'));
      }
      props.onInvitations();
    });

  const linkedName = person.user_id ? nameOf(person.user_id) : null;
  const conflictName = person.link_conflict_user_id ? nameOf(person.link_conflict_user_id) : null;
  const day = new Intl.DateTimeFormat(tag, { dateStyle: 'medium' });
  return (
    <section className="person-account" aria-labelledby="person-account">
      <h2 id="person-account">{t('app.people.accountTitle')}</h2>
      {person.user_id ? (
        <p>
          {linkedName ? t('app.people.linkedTo', { name: linkedName }) : t('app.people.linkedToAn')}{' '}
          {props.manage && (
            <button type="button" className="button" onClick={() => void unlink()}>
              {t('app.people.unlink')}
            </button>
          )}
        </p>
      ) : (
        <p>{t('app.people.noAccount')}</p>
      )}
      {person.email_differs === true && <p className="notice warning">{t('app.people.emailDiffers')}</p>}
      {person.link_conflict_user_id && (
        <p className="notice warning">
          {t('app.people.linkConflict', { name: conflictName ?? t('app.people.anAccount') })}
        </p>
      )}
      {!person.user_id && props.manage && !blind && !picking && (
        <p>
          <button type="button" className="button" onClick={() => setPicking(true)}>
            {t('app.people.linkAccount')}
          </button>
        </p>
      )}
      {!person.user_id && props.manage && !blind && picking && (
        <PersonPicker
          label={t('app.people.accountPick')}
          onPick={(picked) => void link(picked.id)}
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
      )}
      {!person.user_id &&
        props.invite &&
        !person.former &&
        (props.pending ? (
          <p>
            {t('app.people.pendingSince', { when: day.format(new Date(props.pending.created_at)) })}{' '}
            <button type="button" className="button" onClick={() => props.pending && void withdraw(props.pending)}>
              {t('app.people.withdraw')}
            </button>
          </p>
        ) : (
          <p>
            <button type="button" className="button" onClick={() => void invite()}>
              {t('app.people.inviteOne')}
            </button>
          </p>
        ))}
      {note && <p role="status">{note}</p>}
      {problem && <p role="alert">{problem}</p>}
    </section>
  );
}
