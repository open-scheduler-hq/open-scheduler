/**
 * People (`/o/<id>/people`, M10 spec §4.1, §4.2): the organization's staff directory, which every member reads, searched
 * and filtered by team, job role and location, former staff on request. Private fields show where the server sends
 * them. People managers add, import and edit the teams' lists, and see the last nightly check; those who may invite
 * people select some and invite them, with who was skipped and why, and withdraw the invitations of people removed
 * since.
 */
import type { Problem } from '@open-scheduler/core';
import { type ReactNode, useMemo, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import { SearchBox } from '../admin/search';
import { todayIn } from '../admin/zoned';
import { problemOf, unwrap } from '../api/problems';
import type { PeopleInvitationOut, Person } from '../api/types';
import { useApi } from '../api/use-api';
import { usePaged } from '../api/use-paged';
import { useI18n } from '../i18n/provider';
import { usePlugins } from '../plugins/load';
import { useShell } from '../products/shell-data';
import { useClients, useSession } from '../session/session';
import { Loaded, ShowMore } from '../ui/loaded';
import { Page } from '../ui/page';
import { LastCheck } from './check';
import { canInvite, canWritePeople, useDirectory } from './directory';
import { type Invited, invitePeople } from './invite';
import { fieldLabel, optionsOf, optionText, usePersonType } from './person-type';

export const PEOPLE_PAGE = 100;

/** Whether a person's last day (`active_until`) is before today where they work. */
export function hasLeft(person: Person, zoneOf: (location: string | null | undefined) => string): boolean {
  return person.active_until !== null && person.active_until < todayIn(zoneOf(person.location_id));
}

/** "People isn't set up yet", and for an organization's admin where to set it up. */
export function NotSetUp(props: { organization: string }) {
  const { t } = useI18n();
  const shell = useShell();
  return (
    <div className="notice">
      <p>{t('app.people.notReady')}</p>
      {shell?.tenantAdmin && (
        <p>
          <Link to={`/o/${encodeURIComponent(props.organization)}/admin/organization`}>
            {t('app.people.notReadyLink')}
          </Link>
        </p>
      )}
    </div>
  );
}

export function PeoplePage() {
  const { t, translator } = useI18n();
  const { org = '' } = useParams();
  usePlugins(org);
  const base = `/o/${encodeURIComponent(org)}`;
  const { app, products } = useClients();
  const directory = useDirectory();
  const managing = canWritePeople(directory);
  const inviting = canInvite(directory);
  const type = usePersonType();
  const locations = useApi((signal) => unwrap(products.GET('/v1/plugins/products/locations', { signal })), [products]);
  const [query, setQuery] = useState('');
  const [team, setTeam] = useState('');
  const [jobRole, setJobRole] = useState('');
  const [location, setLocation] = useState('');
  const [former, setFormer] = useState(false);
  const paged = usePaged<Person>(
    (cursor, signal) =>
      unwrap(
        products.GET('/v1/plugins/products/people', {
          params: {
            query: {
              limit: PEOPLE_PAGE,
              ...(query ? { q: query } : {}),
              ...(team ? { team } : {}),
              ...(jobRole ? { job_role: jobRole } : {}),
              ...(location ? { location } : {}),
              ...(former ? { include_former: true } : {}),
              ...(cursor ? { cursor } : {}),
            },
          },
          signal,
        }),
      ),
    [products, query, team, jobRole, location, former],
    (person) => person.id,
  );
  const pending = useApi(
    async (signal) =>
      inviting ? (await unwrap(app.GET('/v1/organization/people-invitations', { signal }))).items : [],
    [app, inviting],
  );
  const people = paged.items ?? [];
  const names = useMemo(() => new Map(people.map((person) => [person.id, person.name])), [people]);
  const invitedIds = useMemo(() => new Set((pending.data ?? []).map((item) => item.person_id)), [pending.data]);
  const places = useMemo(() => new Map((locations.data?.items ?? []).map((item) => [item.id, item])), [locations.data]);
  const zoneOf = (id: string | null | undefined) =>
    places.get(id ?? '')?.time_zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  // A selection is of the rows shown: another search or filter starts a new one, so no one is sent unseen.
  const shownBy = `${query}\n${team}\n${jobRole}\n${location}\n${former}`;
  const [selectedFor, setSelectedFor] = useState(shownBy);
  if (selectedFor !== shownBy) {
    setSelectedFor(shownBy);
    setSelected(new Set());
  }
  const [result, setResult] = useState<Invited | null>(null);
  const [sending, setSending] = useState(false);
  const arrived = (useLocation().state as { note?: unknown } | null)?.note;

  const notReady = directory?.ready === false || paged.problem?.code === 'products.people_not_ready';
  if (notReady) {
    return (
      <Page title={t('app.people.title')}>
        <NotSetUp organization={org} />
      </Page>
    );
  }

  const invite = async (ids: readonly string[]) => {
    setSending(true);
    const answer = await invitePeople(app, ids);
    setSending(false);
    setResult(answer);
    setSelected(new Set());
    pending.reload();
  };
  const toggle = (id: string, on: boolean) =>
    setSelected((before) => {
      const next = new Set(before);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const allShown = people.length > 0 && people.every((person) => selected.has(person.id));
  // Only people managers get the column: a member is sent their own Email, and one cell of a column is no list.
  const showsEmail = managing && people.some((person) => typeof person.fields.email === 'string');
  const filter = (
    key: string,
    value: string,
    set: (value: string) => void,
    options: { value: string; label: string }[],
  ) => (
    <div className="field">
      <label htmlFor={`people-filter-${key}`}>{fieldLabel(type.data, key, t)}</label>
      <select id={`people-filter-${key}`} value={value} onChange={(event) => set(event.currentTarget.value)}>
        <option value="">{t('app.people.filterAll')}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
  const account = (person: Person): ReactNode => {
    if (person.user_id) return <span className="tag">{t('app.people.linked')}</span>;
    if (invitedIds.has(person.id)) return <span className="tag">{t('app.people.invited')}</span>;
    return null;
  };

  return (
    <Page title={t('app.people.title')} className="people-page">
      {managing && (
        <p className="page-actions">
          <Link className="button primary" to={`${base}/people/new`}>
            {t('app.people.add')}
          </Link>
          <Link className="button" to={`${base}/people/import`}>
            {t('app.people.importCsv')}
          </Link>
          <Link className="button" to={`${base}/people/lists`}>
            {t('app.people.lists.title')}
          </Link>
        </p>
      )}
      {typeof arrived === 'string' && (
        <p className="notice" role="status">
          {arrived}
        </p>
      )}
      <div className="people-filters">
        <SearchBox label={t('app.people.search')} onSearch={setQuery} />
        {filter('team', team, setTeam, optionsOf(type.data, 'team'))}
        {filter('job_role', jobRole, setJobRole, optionsOf(type.data, 'job_role'))}
        {filter(
          'location',
          location,
          setLocation,
          (locations.data?.items ?? []).map((item) => ({ value: item.id, label: item.name })),
        )}
        <label className="checkbox">
          <input type="checkbox" checked={former} onChange={(event) => setFormer(event.currentTarget.checked)} />
          {t('app.people.showFormer')}
        </label>
      </div>
      {result && <InviteSummary result={result} names={names} sending={sending} onAgain={(ids) => void invite(ids)} />}
      {inviting && people.length > 0 && (
        <div className="people-selection">
          <label className="checkbox">
            <input
              type="checkbox"
              checked={allShown}
              onChange={(event) => {
                const on = event.currentTarget.checked;
                setSelected(on ? new Set(people.map((person) => person.id)) : new Set());
              }}
            />
            {t('app.people.selectAll')}
          </label>
          <button
            type="button"
            className="button"
            disabled={selected.size === 0 || sending}
            onClick={() => void invite(people.filter((person) => selected.has(person.id)).map((person) => person.id))}
          >
            {t('app.people.invite', { count: selected.size })}
          </button>
        </div>
      )}
      <Loaded loading={paged.loading && paged.items === undefined} problem={paged.problem} reload={paged.reload}>
        {people.length === 0 ? (
          <p className="admin-empty">{t('app.people.empty')}</p>
        ) : (
          <div className="admin-list">
            <table>
              <caption className="visually-hidden">{t('app.people.title')}</caption>
              <thead>
                <tr>
                  {inviting && (
                    <th scope="col">
                      <span className="visually-hidden">{t('app.people.select')}</span>
                    </th>
                  )}
                  <th scope="col">{t('app.people.name')}</th>
                  <th scope="col">{fieldLabel(type.data, 'team', t)}</th>
                  <th scope="col">{fieldLabel(type.data, 'job_role', t)}</th>
                  <th scope="col">{fieldLabel(type.data, 'location', t)}</th>
                  {showsEmail && <th scope="col">{fieldLabel(type.data, 'email', t)}</th>}
                  <th scope="col">{t('app.people.account')}</th>
                </tr>
              </thead>
              <tbody>
                {people.map((person) => (
                  <tr key={person.id} data-row={person.id}>
                    {inviting && (
                      <td>
                        <input
                          type="checkbox"
                          aria-label={t('app.people.selectOne', { name: person.name })}
                          checked={selected.has(person.id)}
                          onChange={(event) => toggle(person.id, event.currentTarget.checked)}
                        />
                      </td>
                    )}
                    <td data-label={t('app.people.name')}>
                      <Link to={`${base}/people/${encodeURIComponent(person.id)}`}>{person.name}</Link>{' '}
                      {person.former ? (
                        <span className="tag">{t('app.people.former')}</span>
                      ) : (
                        hasLeft(person, zoneOf) && <span className="tag">{t('app.people.left')}</span>
                      )}
                    </td>
                    <td data-label={fieldLabel(type.data, 'team', t)}>
                      {optionText(type.data, 'team', person.fields.team)}
                    </td>
                    <td data-label={fieldLabel(type.data, 'job_role', t)}>
                      {optionText(type.data, 'job_role', person.fields.job_role)}
                    </td>
                    <td data-label={fieldLabel(type.data, 'location', t)}>
                      {places.get(person.location_id ?? '')?.name ?? ''}
                    </td>
                    {showsEmail && (
                      <td data-label={fieldLabel(type.data, 'email', t)}>
                        {typeof person.fields.email === 'string' ? person.fields.email : ''}
                      </td>
                    )}
                    <td data-label={t('app.people.account')}>{account(person)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <ShowMore more={paged.more} loading={paged.loading} onMore={paged.showMore} />
      </Loaded>
      {inviting && pending.data && (
        <GoneInvitations
          pending={pending.data}
          onWithdrawn={() => pending.reload()}
          formatProblem={(problem) => translator.formatProblem(problem)}
        />
      )}
      {managing && <LastCheck names={names} />}
    </Page>
  );
}

const REASONS = ['no_email', 'email_invalid', 'linked', 'invited', 'not_found'] as const;

function InviteSummary(props: {
  result: Invited;
  names: ReadonlyMap<string, string>;
  sending: boolean;
  onAgain(ids: string[]): void;
}) {
  const { t, translator } = useI18n();
  const { status } = useSession();
  const { result } = props;
  const name = (id: string) => props.names.get(id) ?? t('app.people.someone');
  const limited = result.skipped.filter((item) => item.reason === 'limit').map((item) => item.person_id);
  const others = result.skipped.filter((item) => (REASONS as readonly string[]).includes(item.reason));
  return (
    <div className="notice people-invited" role="status">
      <p>{t('app.people.invitedCount', { count: result.invited.length })}</p>
      {result.invited.length > 0 && status.smtp === false && <p>{t('app.people.noEmail')}</p>}
      {others.length > 0 && (
        <ul>
          {others.map((item) => (
            <li key={item.person_id}>{t(`app.people.skip.${item.reason}`, { name: name(item.person_id) })}</li>
          ))}
        </ul>
      )}
      {limited.length > 0 && (
        <p>
          {t('app.people.limit', { count: limited.length })}{' '}
          <button type="button" className="button" disabled={props.sending} onClick={() => props.onAgain(limited)}>
            {t('app.people.inviteAgain')}
          </button>
        </p>
      )}
      {result.problem && (
        <p role="alert">
          {translator.formatProblem(result.problem)} {t('app.people.unsent', { count: result.unsent.length })}
        </p>
      )}
    </div>
  );
}

/** The pending invitations whose person isn't in People any more (removed, or former staff): each can be withdrawn. */
function GoneInvitations(props: {
  pending: readonly PeopleInvitationOut[];
  onWithdrawn(): void;
  formatProblem(problem: Problem): string;
}) {
  const { t, tag } = useI18n();
  const { app } = useClients();
  const gone = props.pending.filter((item) => item.gone);
  const [problem, setProblem] = useState<Problem | null>(null);
  if (gone.length === 0) return null;
  const day = new Intl.DateTimeFormat(tag, { dateStyle: 'medium' });
  return (
    <section className="people-gone" aria-labelledby="people-gone">
      <h2 id="people-gone">{t('app.people.goneTitle')}</h2>
      {problem && <p role="alert">{props.formatProblem(problem)}</p>}
      <ul>
        {gone.map((item) => (
          <li key={item.id}>
            {t('app.people.goneLine', { when: day.format(new Date(item.created_at)) })}{' '}
            <button
              type="button"
              className="button"
              onClick={async () => {
                try {
                  await unwrap(
                    app.DELETE('/v1/organization/people-invitations/{invitation_id}', {
                      params: { path: { invitation_id: item.id } },
                    }),
                  );
                } catch (error) {
                  const found = problemOf(error).problem;
                  if (found?.code !== 'invitation.not_found') setProblem(found);
                }
                props.onWithdrawn();
              }}
            >
              {t('app.people.withdraw')}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
