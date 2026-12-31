/**
 * People (`/o/<id>/people`, M10 spec §4.1, §4.2): the organization's staff directory, which every member reads, searched
 * and filtered by team, job role and location, former staff on request. Private fields show where the server sends
 * them. People managers add someone in a dialog over the list (`…/new`, new-person.tsx), import and edit the teams'
 * lists, and see the last nightly check; those who may invite people select some and invite them, with who was skipped
 * and why, and withdraw the invitations of people removed since.
 */
import UploadFileOutlined from '@mui/icons-material/UploadFileOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import MuiLink from '@mui/material/Link';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { Problem } from '@open-scheduler/core';
import { memo, type ReactNode, useCallback, useId, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router';
import { SearchBox } from '../admin/search';
import { StatusLine } from '../admin/status-line';
import { todayIn } from '../admin/zoned';
import { problemOf, unwrap } from '../api/problems';
import type { PeopleInvitationOut, Person } from '../api/types';
import { useApi } from '../api/use-api';
import { usePaged } from '../api/use-paged';
import { useI18n } from '../i18n/provider';
import { usePlugins } from '../plugins/load';
import { useShell } from '../products/shell-data';
import { Rows } from '../reads/rows';
import { usePageQuery, useRouteDialog, withChosen } from '../routing/dialog-address';
import { useKeptSearch } from '../routing/kept-search';
import { useClients, useSession } from '../session/session';
import { NARROW_PX } from '../shell/narrow';
import { TOUCH } from '../theme/theme';
import { AddButton, useHolds } from '../ui/add-button';
import { Empty } from '../ui/empty';
import { CheckboxField, type Choice, SelectField } from '../ui/field';
import { Filters } from '../ui/filters';
import { useFocusRow } from '../ui/focus-row';
import { Hint } from '../ui/hint';
import { Loaded, ShowMore } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { PersonAvatar } from '../ui/person-avatar';
import { Spoken } from '../ui/spoken';
import { ListCell, ListRow, ListTable } from '../ui/table';
import { Tag } from '../ui/tag';
import type { FromList } from './back-to-people';
import { LastCheck } from './check';
import { canInvite, canWritePeople, useDirectory } from './directory';
import { type Invited, invitePeople } from './invite';
import { NewPersonDialog } from './new-person';
import { Lines, Part } from './parts';
import { PersonPage } from './person-page';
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
    <Notice kind="info">
      <p>{t('app.people.notReady')}</p>
      {shell?.tenantAdmin && (
        <p>
          <MuiLink component={Link} to={`/o/${encodeURIComponent(props.organization)}/admin/organization`}>
            {t('app.people.notReadyLink')}
          </MuiLink>
        </p>
      )}
    </Notice>
  );
}

/** The columns' names: over the table, and over each cell where a row is a card. */
interface Labels {
  select: string;
  name: string;
  team: string;
  jobRole: string;
  location: string;
  email: string;
  account: string;
}

const CARDS = `@container (max-width: ${NARROW_PX - 0.02}px)`;

/** On a phone a person's card has its short facts side by side, so more people are in sight at once. */
const PeopleTable = styled(ListTable)({
  '& th:has(> .visually-hidden), & .people-select': { width: 52, paddingInlineEnd: 0 },
  [CARDS]: {
    '& tbody tr': { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0 12px' },
    '& tbody td': { minWidth: 0 },
    '& tbody tr:has(> .people-select)': { gridTemplateColumns: 'auto repeat(2, minmax(0, 1fr))' },
    '& tbody td.people-name, & tbody td.people-email': { gridColumn: 'span 2' },
    // Beside all lines of the card; what they are is plain to see, and said by the names of the box and the link.
    '& tbody td.people-select': { gridRow: '1 / span 5', width: 'auto', paddingInlineEnd: 4 },
    '& tbody td.people-select[data-label]::before, & tbody td.people-name[data-label]::before': { display: 'none' },
    '& tbody td.people-name': { alignSelf: 'center' },
  },
});

/**
 * One person's row, drawn anew only when it changes: a list of hundreds answers at once when one of them is selected.
 * `selected`: null where nobody is invited; `email`: null where the column isn't there.
 */
const PersonRow = memo(function PersonRow(props: {
  id: string;
  name: string;
  to: string;
  /** For the way back from their page. */
  from: FromList;
  mark: string | null;
  team: string;
  jobRole: string;
  location: string;
  email: string | null;
  account: string | null;
  selected: boolean | null;
  labels: Labels;
  onSelect(id: string, on: boolean): void;
}) {
  const { t } = useI18n();
  const { id, name, labels, selected } = props;
  return (
    <ListRow rowKey={id}>
      {selected !== null && (
        <ListCell label={labels.select} className="people-select">
          <Checkbox
            checked={selected}
            onChange={(_, on) => props.onSelect(id, on)}
            slotProps={{ input: { 'aria-label': t('app.people.selectOne', { name }) } }}
            sx={{ my: -1, ml: -1 }}
          />
        </ListCell>
      )}
      <ListCell label={labels.name} className="people-name">
        <Box sx={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <PersonAvatar name={name} size={28} />
          {/* A long name takes a second line beside the picture, not under it. */}
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 10px', minWidth: 0 }}>
            <MuiLink
              component={Link}
              to={props.to}
              state={props.from}
              sx={{ minWidth: 0, fontWeight: 550, overflowWrap: 'anywhere' }}
            >
              {name}
            </MuiLink>
            {props.mark && <Tag>{props.mark}</Tag>}
          </Box>
        </Box>
      </ListCell>
      <ListCell label={labels.team}>{props.team}</ListCell>
      <ListCell label={labels.jobRole}>{props.jobRole}</ListCell>
      <ListCell label={labels.location}>{props.location}</ListCell>
      {props.email !== null && (
        <ListCell label={labels.email} className="people-email">
          {props.email}
        </ListCell>
      )}
      <ListCell label={labels.account}>{props.account && <Tag>{props.account}</Tag>}</ListCell>
    </ListRow>
  );
});

/** `…/people/<person>` is a person's page; the list has the rest, also `…/people/new`, the dialog over it. */
export function PeopleRoute() {
  const { person } = useParams();
  return person === undefined || person === 'new' ? <PeoplePage /> : <PersonPage />;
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
  // Kept where Back finds them: the filters in the address, what is searched for (a name) with the page's step only.
  const dialog = useRouteDialog('person', ['me']);
  const address = usePageQuery();
  const [chosen, write] = address;
  const searched = useKeptSearch(address, dialog.value !== null);
  const query = searched.text;
  /** The filter `name` of the address, unless it is known by now that there is no such choice (any more). */
  const filterOf = (name: string, choices: readonly Choice[] | null | undefined) => {
    const value = chosen.get(name) ?? '';
    return !choices || choices.some((choice) => choice.value === value) ? value : '';
  };
  const teams = type.data && optionsOf(type.data, 'team');
  const jobRoles = type.data && optionsOf(type.data, 'job_role');
  const locationChoices = locations.data?.items.map((item) => ({ value: item.id, label: item.name }));
  const team = filterOf('team', teams);
  const jobRole = filterOf('job_role', jobRoles);
  const location = filterOf('location', locationChoices);
  const former = chosen.get('former') !== null;
  const choose = (name: string, value: string) => write((now) => withChosen(now, { [name]: value }));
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
  const whomId = useId();
  const hinted = selected.size === 0 && !pending.loading; // who has an invitation is known
  const [selectedFor, setSelectedFor] = useState(shownBy);
  if (selectedFor !== shownBy) {
    setSelectedFor(shownBy);
    setSelected(new Set());
  }
  const toggle = useCallback(
    (id: string, on: boolean) =>
      setSelected((before) => {
        const next = new Set(before);
        if (on) next.add(id);
        else next.delete(id);
        return next;
      }),
    [],
  );
  const labels = useMemo<Labels>(
    () => ({
      select: t('app.people.select'),
      name: t('app.people.name'),
      team: fieldLabel(type.data, 'team', t),
      jobRole: fieldLabel(type.data, 'job_role', t),
      location: fieldLabel(type.data, 'location', t),
      email: fieldLabel(type.data, 'email', t),
      account: t('app.people.account'),
    }),
    [type.data, t],
  );
  const narrowed = Boolean(query || team || jobRole || location);
  const holds = useHolds(paged.items, narrowed);
  // The title's buttons come together, once it's known whether adding is one of them: it stands first, and would push
  // the others away from who is about to press them.
  const [read, setRead] = useState(false);
  if (!read && !paged.loading) setRead(true);
  const [result, setResult] = useState<Invited | null>(null);
  const [sending, setSending] = useState(false);
  // What was done last: here, or on the page of someone who isn't there any more.
  const arrived = (useLocation().state as { note?: unknown } | null)?.note;
  const [said, setSaid] = useState<ReactNode>(typeof arrived === 'string' ? arrived : null);
  const line = useRef<HTMLParagraphElement>(null);
  const focusRow = useFocusRow(paged.items, line);
  const me = useSearchParams()[0].get('me') !== null;

  const narrowing = String(chosen);
  const from = useMemo<FromList>(() => ({ list: narrowing, search: query }), [narrowing, query]);

  const notReady = directory?.ready === false || paged.problem?.code === 'products.people_not_ready';
  if (notReady) {
    return (
      <Page title={t('app.people.title')} wide>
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
  const allShown = people.length > 0 && people.every((person) => selected.has(person.id));
  // Only people managers get the column: a member is sent their own Email, and one cell of a column is no list.
  const showsEmail = managing && people.some((person) => typeof person.fields.email === 'string');
  const filter = (name: string, value: string, options: readonly Choice[] | null | undefined) => (
    <SelectField
      name={name}
      label={fieldLabel(type.data, name, t)}
      value={value}
      onChange={(next) => choose(name, next)}
      options={[{ value: '', label: t('app.people.filterAll') }, ...(options ?? [])]}
    />
  );
  const account = (person: Person): string | null => {
    if (person.user_id) return t('app.people.linked');
    return invitedIds.has(person.id) ? t('app.people.invited') : null;
  };
  const mark = (person: Person): string | null => {
    if (person.former) return t('app.people.former');
    return hasLeft(person, zoneOf) ? t('app.people.left') : null;
  };
  const whom = people.some((person) => account(person) === null && mark(person) === null)
    ? t('app.people.selectWhom')
    : t('app.people.nobodyToInvite');
  const pageOf = (person: Person) => `${base}/people/${encodeURIComponent(person.id)}`;
  const add = <AddButton {...dialog.link('new')}>{t('app.people.add')}</AddButton>;

  return (
    <Page
      title={t('app.people.title')}
      wide
      actions={
        managing &&
        read && (
          <>
            <Button component={Link} to={`${base}/people/lists`} state={from}>
              {t('app.people.lists.title')}
            </Button>
            <Button component={Link} to={`${base}/people/import`} state={from} startIcon={<UploadFileOutlined />}>
              {t('app.people.importCsv')}
            </Button>
            {holds && add}
          </>
        )
      }
    >
      <StatusLine ref={line}>{said}</StatusLine>
      <PeopleFilters>
        <SearchBox key={searched.round} label={t('app.people.search')} initial={query} onSearch={searched.write} />
        {filter('team', team, teams)}
        {filter('job_role', jobRole, jobRoles)}
        {filter('location', location, locationChoices)}
        {/* On the line of the lists' controls, not of their names: its box in the middle of theirs. */}
        <Box sx={{ alignSelf: 'flex-end', pb: '7px', [TOUCH]: { pb: '10px' } }}>
          <CheckboxField
            name="former"
            label={t('app.people.showFormer')}
            checked={former}
            onChange={(on) => choose('former', on ? '1' : '')}
          />
        </Box>
      </PeopleFilters>
      {result && (
        <InviteSummary
          organization={org}
          result={result}
          names={names}
          sending={sending}
          onAgain={(ids) => void invite(ids)}
        />
      )}
      {inviting && people.length > 0 && (
        <Selection>
          <FormControlLabel
            control={
              <Checkbox
                checked={allShown}
                indeterminate={selected.size > 0 && !allShown}
                onChange={(_, on) => setSelected(on ? new Set(people.map((person) => person.id)) : new Set())}
              />
            }
            label={t('app.people.selectAll')}
          />
          {hinted && <Hint id={whomId}>{whom}</Hint>}
          <Button
            disabled={selected.size === 0 || sending}
            aria-describedby={hinted ? whomId : undefined}
            onClick={() => void invite(people.filter((person) => selected.has(person.id)).map((person) => person.id))}
          >
            {t('app.people.invite', { count: selected.size })}
          </Button>
        </Selection>
      )}
      <Loaded loading={paged.loading && paged.items === undefined} problem={paged.problem} reload={paged.reload}>
        {people.length === 0 ? (
          <Empty
            title={narrowed ? t('app.people.noneFound') : t('app.people.empty')}
            action={managing && !narrowed && add}
          />
        ) : (
          <PeopleTable
            label={t('app.people.title')}
            columns={[
              ...(inviting ? [{ label: labels.select, hidden: true }] : []),
              labels.name,
              labels.team,
              labels.jobRole,
              labels.location,
              ...(showsEmail ? [labels.email] : []),
              labels.account,
            ]}
          >
            {people.map((person) => (
              <PersonRow
                key={person.id}
                id={person.id}
                name={person.name}
                to={pageOf(person)}
                from={from}
                mark={mark(person)}
                team={optionText(type.data, 'team', person.fields.team)}
                jobRole={optionText(type.data, 'job_role', person.fields.job_role)}
                location={places.get(person.location_id ?? '')?.name ?? ''}
                email={showsEmail ? (typeof person.fields.email === 'string' ? person.fields.email : '') : null}
                account={account(person)}
                selected={inviting ? selected.has(person.id) : null}
                labels={labels}
                onSelect={toggle}
              />
            ))}
          </PeopleTable>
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
      {dialog.value !== null && (
        <NewPersonDialog
          organization={org}
          me={me}
          type={type}
          locations={locations}
          onClose={dialog.close}
          onAdded={(person) => {
            setSaid(
              <>
                {t('app.people.new.added', { name: person.name })}{' '}
                <MuiLink component={Link} to={pageOf(person)} state={from}>
                  {t('app.people.new.open')}
                </MuiLink>
              </>,
            );
            paged.add(person);
            focusRow(person.id);
          }}
        />
      )}
    </Page>
  );
}

/** On a phone the lists stand two beside each other, so the people begin on the first screen. */
const PeopleFilters = styled(Filters)(({ theme }) => ({
  [theme.breakpoints.down('sm')]: { '& > .field': { flexBasis: '9rem' }, '& > .admin-search': { flexBasis: '100%' } },
}));

/** What can be done with several people at once, over their list. */
const Selection = styled('div')({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  marginBottom: 12,
  // The box on the line of those under it.
  padding: '6px 14px 6px 18px',
  borderRadius: 10,
  backgroundColor: 'var(--mui-palette-background-side)',
});

/** What the person's own page can put right. */
const EMAIL_REASONS: ReadonlySet<string> = new Set(['no_email', 'email_invalid']);

const REASONS = ['no_email', 'email_invalid', 'linked', 'invited', 'not_found'] as const;

function InviteSummary(props: {
  organization: string;
  result: Invited;
  names: ReadonlyMap<string, string>;
  sending: boolean;
  onAgain(ids: string[]): void;
}) {
  const { t, translator } = useI18n();
  const { status } = useSession();
  const admin = useShell()?.tenantAdmin === true;
  const { result } = props;
  const unsent = result.invited.length > 0 && status.smtp === false;
  const name = (id: string) => props.names.get(id) ?? t('app.people.someone');
  const limited = result.skipped.filter((item) => item.reason === 'limit').map((item) => item.person_id);
  const others = result.skipped.filter((item) => (REASONS as readonly string[]).includes(item.reason));
  return (
    <Box sx={{ mb: 2 }}>
      <Notice kind={result.problem || result.skipped.length > 0 ? 'warning' : 'success'}>
        <div role="status">
          <Spoken>
            <p>{t('app.people.invitedCount', { count: result.invited.length })}</p>
            {unsent && <p>{t('app.people.noEmail')}</p>}
          </Spoken>
        </div>
        {unsent && admin && (
          <Link to={`/o/${encodeURIComponent(props.organization)}/admin/members`}>{t('app.people.openMembers')}</Link>
        )}
        {others.length > 0 && (
          <Lines>
            {others.map((item) => (
              <li key={item.person_id}>
                <span role="status">
                  <Spoken>{t(`app.people.skip.${item.reason}`, { name: name(item.person_id) })}</Spoken>
                </span>
                {/* Beside the message, not in it: it can be pressed from the first moment. */}
                {EMAIL_REASONS.has(item.reason) && (
                  <>
                    {' '}
                    <Link
                      to={`/o/${encodeURIComponent(props.organization)}/people/${encodeURIComponent(item.person_id)}`}
                    >
                      {t(`app.people.skip.${item.reason}.fix`)}
                    </Link>
                  </>
                )}
              </li>
            ))}
          </Lines>
        )}
        {limited.length > 0 && (
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 12px', mt: 0.5 }}>
            <span role="status">
              <Spoken>{t('app.people.limit', { count: limited.length })}</Spoken>
            </span>
            <Button size="small" disabled={props.sending} onClick={() => props.onAgain(limited)}>
              {t('app.people.inviteAgain')}
            </Button>
          </Box>
        )}
        {result.problem && (
          <p role="alert">
            {translator.formatProblem(result.problem)} {t('app.people.unsent', { count: result.unsent.length })}
          </p>
        )}
      </Notice>
    </Box>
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
    <Part aria-labelledby="people-gone">
      <Typography variant="h2" id="people-gone" sx={{ mb: 1.5 }}>
        {t('app.people.goneTitle')}
      </Typography>
      {problem && (
        <Box sx={{ mb: 1.5 }}>
          <Notice kind="error">{props.formatProblem(problem)}</Notice>
        </Box>
      )}
      <Rows>
        {gone.map((item) => (
          <li key={item.id}>
            <Box component="span" sx={{ flex: '1 1 16rem', minWidth: 0 }}>
              {t('app.people.goneLine', { when: day.format(new Date(item.created_at)) })}
            </Box>
            <Button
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
            </Button>
          </li>
        ))}
      </Rows>
    </Part>
  );
}
