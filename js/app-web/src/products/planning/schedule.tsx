/**
 * The Schedule (M10 spec §7.2), Planning's home page: people by team and the open roles on the timeline, in the plan's
 * zone, each allocation in its project's color, with a utilization strip in percent (red above 100%, core's levels).
 * The timeline's filter panel filters by team, job role, skills and project (its projects under their clients'
 * headings); the page's own selects by client (that client's projects; only clients with projects) and location. Open
 * roles have none of those fields, so a filter on people hides them, and the page says so.
 *
 * Planners draw to allocate: the drawing is cancelled and Planning's own dialog asks (project, days, hours a day or
 * percent, tentative, note); moves and resizes go through the timeline. "New allocation" beside the title opens the same
 * dialog, which then asks for the person and the days too. Drawn or pressed before the people are read, the page says so
 * and the dialog opens once they are; when they can't be read, it says why. A team member's drawing does nothing.
 *
 * One click, a tap or Enter opens an allocation: in the same dialog when the reader may change it and it is one
 * person's or one open role's; one of several people, a repeating one, and what they only read open in the timeline's
 * own form.
 * An open role's allocation leads to swapping a person into the role; what came of it stands above the timeline, like
 * what came of an allocation. Below the timeline, for planners, the open roles. The scale and the day shown are in the address. With nobody in
 * People and no open role, the page says so in the timeline's place, with the way to add people.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import {
  type Booking,
  type BookingAction,
  canonicalLocale,
  type Filter,
  type Problem,
  PSEUDO_LOCALE,
  toPicker,
  type Warning,
} from '@open-scheduler/core';
import { Timeline, type TimelineProps } from '@open-scheduler/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { StatusLine } from '../../admin/status-line';
import { unwrap } from '../../api/problems';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { API_BASE } from '../../pages/workspace';
import { readWorkspaceUrl } from '../../pages/workspace-url';
import { NobodyYet } from '../../people/nobody-yet';
import { usePlugins } from '../../plugins/load';
import { useResourceDialog } from '../../routing/dialog-address';
import { useClients } from '../../session/session';
import { AddButton } from '../../ui/add-button';
import { SelectField } from '../../ui/field';
import { Filters } from '../../ui/filters';
import { Loaded } from '../../ui/loaded';
import { Notice } from '../../ui/notice';
import { Page } from '../../ui/page';
import type { BuiltinPageProps } from '../builtin';
import { barOf, FromBar } from '../parts/from-bar';
import { AllocateDialog, ChangeDialog } from './allocate';
import { awayTexts, useAway } from './away';
import { type PlanningData, type PlanRow, usePlanning, usePlanPeople } from './data';
import { OpenRoles } from './open-roles';
import { PeopleFailed } from './parts';
import { SwapDialog, swappedText } from './swap';
import { planningRegistry } from './words';

type Drawn = CustomEvent<{ resources: string[]; start: Date; end: Date }>;
type Refused = CustomEvent<{ problem: Problem; message: string }>;
type Saved = CustomEvent<{ warnings: readonly Warning[] }>;
type Opened = CustomEvent<{ booking: Booking; allowed: readonly BookingAction[] }>;
type TimelineElement = HTMLElement & { reload?(): Promise<void>; openBooking?(id: string): void };

const NONE: readonly Warning[] = [];
const NO_ONE: readonly PlanRow[] = [];

/** The Person type's fields a filter on people narrows by, none of which an open role has (§4.1). */
const PEOPLE_FIELDS = ['team', 'job_role', 'skills', 'location'] as const;
const LOCATION = 'location';
/** The client select's choices besides a client: every project, the projects of no client, the panel's own choice. */
const ALL = '';
const NO_CLIENT = '-';
const CHOSEN = '*';
/** BCP 47's days, Monday first: the values of a tag's `fw` keyword (its week's first day). */
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

/**
 * `tag` with `weekStart` (1 Monday … 7 Sunday), the plan's first day of the week, as its `fw` keyword: the timeline
 * starts its weeks, and counts its utilization's, where its tag's week starts, and the plan's hours and reports count
 * from that day, whatever the language's. The tag as it is for a day out of range or the pseudo-locale.
 */
export function withWeekStart(tag: string, weekStart: number): string {
  const day = DAYS[weekStart - 1];
  const canonical = canonicalLocale(tag);
  if (day === undefined || canonical === PSEUDO_LOCALE) return tag;
  const keyed = /-fw-[a-z]+/.test(canonical)
    ? canonical.replace(/-fw-[a-z]+/, `-fw-${day}`)
    : canonical.includes('-u-')
      ? canonical.replace('-u-', `-u-fw-${day}-`)
      : `${canonical}-u-fw-${day}`;
  try {
    return Intl.getCanonicalLocales(keyed)[0] ?? tag;
  } catch {
    return tag;
  }
}

/**
 * The timeline's frame: as high as the window leaves it under the page's head and its lists, so that its own rows
 * scroll and not the page; the open roles stand under it.
 */
const Plan = styled('div')(({ theme }) => ({
  height: 'calc(100dvh - 15.75rem)',
  minHeight: '24rem',
  marginBottom: 24,
  overflow: 'hidden',
  border: `1px solid ${(theme.vars ?? theme).palette.divider}`,
  borderRadius: 10,
  '& > *': { display: 'block', height: '100%' },
}));

/** What a new allocation begins with: whose row was drawn on (null: to be chosen) and the days, empty until chosen. */
interface New {
  resource: string | null;
  start: string;
  end: string;
}

/** What the dialog is asked for: a new allocation, or to change the one of `bar`, which may be removed there or not. */
type Asked = New | { booking: Booking; removable: boolean; bar: HTMLElement | null };

/** Whether the plan is without open roles and the reader is none of its people: only the people say who is in it. */
const isBare = (data: PlanningData) => data.ownPerson === null && data.roles.length === 0;

export function SchedulePage(props: BuiltinPageProps) {
  const { t } = useI18n();
  const plan = usePlanning(props.organization, props.workspace);
  const [asked, setAsked] = useState<Asked | null>(null);
  // While the plan has nobody to plan, adding people is the one thing to do. Null until the plan below says so.
  const [nobody, setNobody] = useState<boolean | null>(null);
  const [addingRole, setAddingRole] = useState(false);
  const someone = plan.data !== undefined && !(nobody ?? isBare(plan.data));
  const plans = someone && plan.data?.can.plan === true;
  return (
    <Page
      wide
      title={props.title}
      subtitle={plans && t('app.planning.schedule.hint')}
      actions={
        <>
          {plans && (
            <AddButton onClick={() => setAsked({ resource: null, start: '', end: '' })}>
              {t('app.planning.allocate.title')}
            </AddButton>
          )}
          {someone && plan.data?.can.roles && (
            <Button onClick={() => setAddingRole(true)}>{t('app.planning.roles.add')}</Button>
          )}
        </>
      }
    >
      <Loaded loading={plan.loading && !plan.data} problem={plan.problem} reload={plan.reload}>
        {plan.data && (
          <Schedule
            {...props}
            data={plan.data}
            reload={plan.reload}
            asked={asked}
            onAsked={setAsked}
            onNobody={setNobody}
            addingRole={addingRole}
            onAddingRole={setAddingRole}
          />
        )}
      </Loaded>
    </Page>
  );
}

/** `filter` showing only the projects `types` (all of them for undefined), the rest kept. */
function withTypes(filter: Filter | null, types: readonly string[] | undefined): Filter {
  const { bookingTypes: _, ...rest } = filter ?? {};
  return types === undefined ? rest : { ...rest, bookingTypes: types };
}

/** `filter` keeping the rows whose field `key` holds one of `values` (any for undefined), the rest kept. */
function withField(filter: Filter | null, key: string, values: readonly string[] | undefined): Filter {
  const { fields: given, ...rest } = filter ?? {};
  const { [key]: _, ...fields } = given ?? {};
  const next = values === undefined ? fields : { ...fields, [key]: values };
  return Object.keys(next).length > 0 ? { ...rest, fields: next } : rest;
}

/**
 * What the client select says of `filter`: every project, a client's, those of no client, or the panel's own. A client
 * without projects is never it, nor "No client" while every project has one: the select doesn't list them.
 */
function clientOf(filter: Filter | null, data: PlanningData): string {
  const types = filter?.bookingTypes;
  if (types === undefined) return ALL;
  const chosen = [...new Set(types)].sort().join(' ');
  const are = (client: string | null) => {
    const ids = data.projectsOfClient(client).map((project) => project.id);
    return ids.length > 0 && ids.sort().join(' ') === chosen;
  };
  const client = [...data.clients.values()].find((item) => are(item.id));
  if (client) return client.id;
  return are(null) ? NO_CLIENT : CHOSEN;
}

function Schedule(
  props: BuiltinPageProps & {
    data: PlanningData;
    reload(): void;
    /** The allocation asked for; null when none is. */
    asked: Asked | null;
    onAsked(asked: Asked | null): void;
    /** Whether the plan has nobody to plan. */
    onNobody(nobody: boolean): void;
    addingRole: boolean;
    onAddingRole(adding: boolean): void;
  },
) {
  const { t, tag } = useI18n();
  const { connection, products } = useClients();
  const { registry } = usePlugins(props.organization);
  const { data, workspace, asked, onAsked, onNobody } = props;
  const people = usePlanPeople(data);
  const locations = useApi(
    async (signal) => (await unwrap(products.GET('/v1/plugins/products/locations', { signal }))).items,
    [products],
  );
  const [search, setSearch] = useSearchParams();
  const resourceDetails = useResourceDialog();
  const url = readWorkspaceUrl(search, false, 'timeline', ['timeline']);
  const [filter, setFilter] = useState<Filter | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  /** Whether the people could not be read the last time that ended. */
  const [unread, setUnread] = useState(false);
  /** What the last change on the timeline was warned of. */
  const [warnings, setWarnings] = useState(NONE);
  const away = useAway(data, warnings, people.data ?? NO_ONE);
  /** The open role a person is being swapped into from one of its bars. */
  const [swapping, setSwapping] = useState<{ role: string; bar: HTMLElement | null } | null>(null);
  const timeline = useRef<TimelineElement>(null);
  const change = asked && 'booking' in asked ? asked : null;
  const added = asked && !('booking' in asked) ? asked : null;
  const row = added ? people.data?.find((item) => item.id === added.resource) : undefined;
  const role = data.roles.find((item) => item.id === swapping?.role && item.activeUntil === null);

  const getHeaders = useCallback(() => connection.headers(), [connection]);
  const refused = useCallback(
    async (event: Refused) => {
      const { problem, message } = event.detail;
      if ((await connection.answered(problem.status, problem)) !== 'handled') setRefusal(message);
    },
    [connection],
  );
  const readTimeline = () => {
    timeline.current?.reload?.().catch(() => undefined);
  };
  const draw = (event: Drawn) => {
    event.preventDefault();
    const { resources, start, end } = event.detail;
    const resource = resources[0];
    // Without the people, the dialog can't say whom it's for: the page says why instead.
    if (!data.can.plan || resource === undefined || people.problem) return;
    const first = toPicker(start, 'start', 'day', data.zone).date;
    // A double click names an instant: the day it's in. Else the end's day is never before the start's.
    const last = end > start ? toPicker(end, 'end', 'day', data.zone).date : first;
    onAsked({ resource, start: first, end: last });
  };
  const viewChanged = (event: CustomEvent<{ view: string; date: string }>) => {
    const { view, date } = event.detail;
    if (view === url.scale && date === url.date) return;
    setSearch({ scale: view, date }, { replace: true });
  };
  /** Whether Planning's form takes the allocation the reader opened. */
  const takes = (event: Opened): boolean => {
    const { booking, allowed } = event.detail;
    const [held, ...others] = booking.resources;
    if (!allowed.includes('update') || !data.projects.has(booking.booking_type_id)) return false;
    if (!held || others.length > 0 || booking.series_id || people.problem) return false;
    if (people.data && !people.data.some((item) => item.id === held.resource_id)) return false;
    // A double click tells of its first click too: what is open already stays as it is.
    if (change?.booking.id !== booking.id) {
      onAsked({ booking, removable: allowed.includes('delete'), bar: barOf(event) });
    }
    return true;
  };
  const opened = (event: Opened) => {
    if (takes(event)) event.preventDefault();
  };
  const clicked = (event: Opened) => {
    if (!takes(event)) timeline.current?.openBooking?.(event.detail.booking.id);
  };
  /** Something was changed on the timeline itself, which says what the server warned of. */
  const changed = (warned: readonly Warning[]) => {
    setRefusal(null);
    setNote(null);
    setWarnings(warned);
  };
  const done = (said: string) => {
    onAsked(null);
    setWarnings(NONE);
    setRefusal(null);
    setNote(said);
    readTimeline();
  };
  const readAgain = () => {
    props.reload();
    readTimeline();
  };

  const client = clientOf(filter, data);
  // Only clients with projects: one without would show nothing at all.
  const clients = [...data.clients.values()].filter((item) => data.projectsOfClient(item.id).length > 0);
  const unowned = data.projectsOfClient(null).length > 0;
  const chooseClient = (value: string) => {
    if (value === CHOSEN) return;
    const types =
      value === ALL ? undefined : data.projectsOfClient(value === NO_CLIENT ? null : value).map((item) => item.id);
    setFilter(withTypes(filter, types));
  };
  const places = locations.data ?? [];
  const located = filter?.fields?.[LOCATION];
  const location = located?.length === 1 ? (located[0] ?? ALL) : ALL;
  const narrowsPeople = PEOPLE_FIELDS.some((key) => (filter?.fields?.[key]?.length ?? 0) > 0);
  // Asked before the people were read, the dialog opens once they are; drawn on another row, it can't.
  const ready = asked !== null && (added && added.resource !== null ? row !== undefined : people.data !== undefined);
  const pending = asked !== null && !ready;
  const status = pending
    ? people.loading
      ? t('app.planning.schedule.readingPeople')
      : people.problem
        ? null
        : t('app.planning.schedule.notPlannable')
    : (note ?? (awayTexts(away, t, tag).join(' ') || null));

  // Rows for sure with someone or an open role in the plan; else the people say, once they are read. When they can't
  // be, the timeline is there, and stays while they are read again.
  const failed = people.problem !== null;
  if (!people.loading && failed !== unread) setUnread(failed);
  const perhapsNobody = isBare(data) && !unread && !people.data?.length;
  useEffect(() => onNobody(perhapsNobody), [onNobody, perhapsNobody]);
  // What was said of the last allocation goes when the next one is asked for. The people, if refused, are read again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each time it is asked, not for each refusal.
  useEffect(() => {
    if (asked === null) return;
    setNote(null);
    setWarnings(NONE);
    if (people.problem) people.reload();
  }, [asked]);
  const plan = perhapsNobody ? (
    <Box sx={{ mb: 3 }}>
      <Loaded loading={!people.data} problem={null} reload={people.reload}>
        <NobodyYet
          organization={props.organization}
          workspace={workspace}
          text={t('app.planning.schedule.addPeople')}
          otherwise={t('app.planning.schedule.managersAddPeople')}
          reload={props.reload}
        />
      </Loaded>
    </Box>
  ) : (
    <>
      <Filters>
        <SelectField
          name="client"
          label={t('app.planning.shared.client')}
          value={client}
          onChange={chooseClient}
          options={[
            { value: ALL, label: t('app.planning.schedule.allClients') },
            ...clients.map((item) => ({ value: item.id, label: item.name })),
            ...(unowned ? [{ value: NO_CLIENT, label: t('app.planning.shared.noClient') }] : []),
            ...(client === CHOSEN ? [{ value: CHOSEN, label: t('app.planning.schedule.chosenProjects') }] : []),
          ]}
        />
        {places.length > 1 && (
          <SelectField
            name="location"
            label={t('app.planning.schedule.location')}
            value={location}
            onChange={(value) => setFilter(withField(filter, LOCATION, value === ALL ? undefined : [value]))}
            options={[
              { value: ALL, label: t('app.planning.schedule.allLocations') },
              ...places.map((place) => ({ value: place.id, label: place.name })),
            ]}
          />
        )}
      </Filters>
      {narrowsPeople && data.roles.length > 0 && (
        <Typography sx={{ mt: -0.5, mb: 1.5, color: 'text.secondary' }}>
          {t('app.planning.schedule.rolesHidden')}
        </Typography>
      )}
      {data.can.plan && people.problem && (
        <Box sx={{ mb: 1.5 }}>
          <PeopleFailed problem={people.problem} reload={people.reload} />
        </Box>
      )}
      <StatusLine>{status}</StatusLine>
      {refusal && (
        <Box sx={{ mb: 1.5 }}>
          <Notice kind="error">{refusal}</Notice>
        </Box>
      )}
      <Plan>
        <Timeline
          ref={timeline}
          workspace={workspace}
          apiBase={API_BASE}
          locale={withWeekStart(tag, data.weekStart)}
          theme="auto"
          timeZone={data.zone}
          registry={planningRegistry(registry)}
          getHeaders={getHeaders}
          filter={filter}
          utilization="percent"
          view={(url.scale ?? 'month') as TimelineProps['view']}
          {...(url.date ? { date: url.date } : {})}
          onFilterChange={(event: CustomEvent<{ filter: Filter }>) => setFilter(event.detail.filter)}
          onViewChange={viewChanged}
          onNewBooking={draw}
          onOpenBooking={opened}
          onBookingClick={clicked}
          openResources
          onOpenResource={(event) => resourceDetails.open(event.detail.resource)}
          onBookingSaved={(event: Saved) => changed(event.detail.warnings)}
          onBookingDeleted={() => changed(NONE)}
          onBookingRejected={refused}
          onError={refused}
        />
      </Plan>
    </>
  );

  // The open roles keep their place whatever is above them: what is typed in their dialog stays.
  return (
    <>
      {plan}
      {(data.can.plan || data.can.roles) && (
        <OpenRoles data={data} reload={readAgain} adding={props.addingRole} onAdding={props.onAddingRole} />
      )}
      {ready && added && (
        <AllocateDialog
          data={data}
          people={people.data ?? []}
          person={row}
          start={added.start}
          end={added.end}
          onDone={done}
          onClose={() => onAsked(null)}
        />
      )}
      {ready && change && (
        <FromBar bar={change.bar}>
          <ChangeDialog
            data={data}
            people={people.data ?? []}
            booking={change.booking}
            removable={change.removable}
            onSwap={(role) => {
              onAsked(null);
              setSwapping({ role, bar: change.bar });
            }}
            onDone={done}
            onClose={() => onAsked(null)}
          />
        </FromBar>
      )}
      {swapping && role && (
        <FromBar bar={swapping.bar}>
          <SwapDialog
            data={data}
            role={role}
            onClose={() => setSwapping(null)}
            onSwapped={(answer, name) => {
              setSwapping(null);
              done(swappedText(answer, name, role.name, t));
              props.reload();
            }}
          />
        </FromBar>
      )}
    </>
  );
}
