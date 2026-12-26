/**
 * Adding members to a group, in a dialog over its page: several are found by name, one after the other, and saved
 * together. Only people with an account can be in a group, so it says where the others are invited.
 */
import type { Problem } from '@open-scheduler/core';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { PersonOut } from '../api/types';
import { useI18n } from '../i18n/provider';
import { canInvite, useDirectory } from '../people/directory';
import { useClients } from '../session/session';
import { useFormState } from '../ui/form';
import { FormDialog } from '../ui/form-dialog';
import { Hint } from '../ui/hint';
import { ChipsField } from './chips-field';
import { type Answer, SEARCH_DELAY } from './finder';
import { PICKER_PAGE, peopleSaid } from './person-picker';
import { adminNotes, formProblem } from './refusal';

export function AddMembers(props: {
  /** Those in the group already, who aren't offered. */
  members: readonly string[];
  onClose(): void;
  onAdd(people: readonly PersonOut[]): Promise<void>;
}) {
  const { t } = useI18n();
  const { org = '' } = useParams();
  const directory = useDirectory();
  const inPeople = directory?.ready === true && canInvite(directory);
  const [picked, setPicked] = useState<readonly PersonOut[]>([]);
  return (
    <FormDialog
      title={t('app.groups.addMembers')}
      submit={t('app.assignments.submit')}
      notes={adminNotes(t)}
      onClose={props.onClose}
      onSubmit={async () => {
        if (picked.length === 0) throw formProblem([{ path: ['user_ids'], code: 'app.assignments.pickMember' }]);
        await props.onAdd(picked);
      }}
    >
      <People members={props.members} picked={picked} onChange={setPicked} />
      <Hint>
        {t('app.groups.accountsOnly')}{' '}
        {inPeople ? (
          <Link to={`/o/${org}/people`}>{t('app.groups.inviteInPeople')}</Link>
        ) : (
          <Link to={`/o/${org}/admin/members`}>{t('app.groups.inviteInMembers')}</Link>
        )}
      </Hint>
    </FormDialog>
  );
}

/** The people picked, each a chip; typing finds one more among the organization's active members. */
function People(props: {
  members: readonly string[];
  picked: readonly PersonOut[];
  onChange(picked: readonly PersonOut[]): void;
}) {
  const { t, translator } = useI18n();
  const { app } = useClients();
  const { edited } = useFormState();
  const { members, picked } = props;
  const [query, setQuery] = useState('');
  const [answer, setAnswer] = useState<Answer<PersonOut> | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);

  useEffect(() => {
    setProblem(null);
    if (!query) {
      setAnswer(null);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(async () => {
      try {
        const params = { query: { q: query, limit: PICKER_PAGE } };
        const page = await unwrap(app.GET('/v1/organization/people', { params, signal }));
        if (!signal.aborted) setAnswer({ items: page.items, more: page.next_cursor !== null });
      } catch (error) {
        const found = problemOf(error);
        if (!signal.aborted && !found.handled) setProblem(found.problem);
      }
    }, SEARCH_DELAY);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [app, query]);

  const offered = (answer?.items ?? []).filter(
    ({ id }) => !members.includes(id) && !picked.some((person) => person.id === id),
  );
  const found = ({ id, display_name }: PersonOut) => ({ value: id, label: display_name });
  return (
    <ChipsField
      name="user_ids"
      label={t('app.groups.newMembers')}
      chosen={picked.map(found)}
      options={offered.map(found)}
      search={{
        placeholder: t('app.groups.findMember'),
        said: problem ? translator.formatProblem(problem) : answer ? peopleSaid(t, answer, offered, true) : '',
        onText: (text) => setQuery(text.trim()),
      }}
      onChange={(ids) => {
        edited();
        props.onChange(
          ids.flatMap((id) => {
            const person = [...picked, ...offered].find((item) => item.id === id);
            return person ? [person] : [];
          }),
        );
      }}
    />
  );
}
