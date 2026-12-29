/**
 * An item's page as Equipment & rooms shows it (M10 spec §6.3; the page is `/o/:org/r/:resource`, which printed QR codes
 * hold): what the item is (`ItemHead`); beside it, or under it on a phone, whether it's out or overdue, what of it is
 * out of service, until when, with the desk's note, what the person needs to book it, and "Book" at a time picked in
 * Equipment's zone, with Equipment's own dialog; the agenda without Maintenance (out of service is said above); and for
 * desk staff every loan of it that is out, returned with the desk's Return dialog (its out-of-service step takes this
 * item's units; the return takes back the whole loan, whose other items it names, read by their ids), and every
 * hand-over due today, each with its person and its button, and "Take out of service" (§6.2). On a phone the item's
 * description and fields come after "Book", which is so in view without scrolling. Every time on the page is in
 * Equipment's zone, which the page names when it isn't the reader's. The loans out are those begun, and those checked
 * out up to a day before their start (as the desk lists them). An item retired before Equipment's today (its
 * `active_until`, §3.15) isn't offered: no "Book", and since when instead; it stays bookable through the API.
 *
 * What the item is comes from what the page read of the resource, and is there while Equipment is asked (`useItem`): it
 * stays where it is when the answer comes, and the rest, whose times need Equipment's zone, waits for it.
 *
 * The page is an item's only when the organization has Equipment and the item is in Equipment's workspace among those
 * the person may view; otherwise, and when the plugin says it isn't an item (404), the person may not read it (403) or
 * Equipment was removed since the shell was read (409), it is any resource's, with the workspace's own agenda and
 * "Book". The time to book it starts at the next step from now that lies within the item's opening hours, its own or
 * its category's; until the person picks another, it moves on when it passes.
 */
import CalendarMonthOutlined from '@mui/icons-material/CalendarMonthOutlined';
import ExpandMoreRounded from '@mui/icons-material/ExpandMoreRounded';
import LinkOutlined from '@mui/icons-material/LinkOutlined';
import SchoolOutlined from '@mui/icons-material/SchoolOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Skeleton from '@mui/material/Skeleton';
import { styled, type Theme } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { type ApiClient, type Booking, CHECK_OUT_AHEAD_MS, type Resource, type Schemas } from '@open-scheduler/core';
import { type ReactNode, useId, useState } from 'react';
import { useSearchParams } from 'react-router';
import { formatDay } from '../../admin/numbers';
import { nextDay } from '../../admin/zoned';
import type { ProductsClient } from '../../api/clients';
import { unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { useWorkspaceToday } from '../../pages/workspace-today';
import { HandoverActions } from '../../reads/handover-actions';
import { MAX_PAGES } from '../../reads/pages';
import { useClients } from '../../session/session';
import { Actions } from '../../ui/actions';
import { useSectionHeading } from '../../ui/details-dialog';
import { FieldGroup } from '../../ui/field';
import { Notice } from '../../ui/notice';
import { formatWhen } from '../../ui/when';
import { personOf, useVisitors, type Visitors } from '../../visitors/people';
import type { Shell } from '../shell-data';
import { instantOf, localOf } from '../times';
import { BookDialog, InEquipmentZone, type SeriesMade, spanOf, startMoved, type Times } from './book';
import { Booked } from './booked';
import { BookingLinkDialog } from './booking-links';
import { type EquipmentCategory, type EquipmentData, linkedDay, readEquipment } from './data';
import { DayAndTime } from './day-and-time';
import { DeskList, LoanLine } from './desk-rows';
import {
  firstFree,
  freeHoursOf,
  type OpenHours,
  openHoursOf,
  openingTimes,
  searchedTimes,
  useWhenPassed,
} from './find';
import { shortSpan } from './find-form';
import { TakeOutOfService } from './out-of-service';
import { IconLine, ItemHead } from './parts';
import { type DeskItem, ReturnLoan, readDeskItems } from './return';

type ItemOut = components['schemas']['ItemOut'];
type OutOfService = components['schemas']['OutOfServiceOut'];

const EQUIPMENT = 'products.equipment';
/**
 * What the plugin answers for something that isn't an item, for someone who may not read it, or once Equipment was
 * removed after the app was read (`products.equipment_not_active`): the page is any resource's.
 */
const QUIET = new Set([403, 404, 409]);

/** Equipment's workspace when the organization has it switched on and the person may view it, else null. */
export function equipmentWorkspaceOf(shell: Shell | null): string | null {
  const found = shell?.products.find(
    (product) => product.id === EQUIPMENT && product.added && product.enabled === true,
  );
  // The server names a product's workspace only to those who may view it.
  return found?.workspace_id ?? null;
}

interface ItemRead {
  data: EquipmentData;
  item: ItemOut;
}

async function readItem(
  library: ApiClient,
  products: ProductsClient,
  workspace: string,
  resource: string,
  signal: AbortSignal,
): Promise<ItemRead> {
  const [data, item] = await Promise.all([
    readEquipment(library, products, workspace, signal),
    unwrap(
      products.GET('/v1/plugins/products/equipment/items/{resource_id}', {
        params: { path: { resource_id: resource } },
        signal,
      }),
    ),
  ]);
  return { data, item };
}

export type ItemState =
  | { is: 'waiting' }
  | { is: 'item'; read: ItemRead; reload(): void }
  /** The page is any resource's; `failed`: because Equipment couldn't be asked. */
  | { is: 'not'; failed: boolean };

/** Asks Equipment about `resource`; nobody is asked without a `workspace`, Equipment's when it has the resource. */
export function useItem(workspace: string | null, resource: string): ItemState {
  const { library, products } = useClients();
  const read = useApi(
    async (signal) => (workspace === null ? null : readItem(library, products, workspace, resource, signal)),
    [library, products, workspace, resource],
  );
  if (workspace === null) return { is: 'not', failed: false };
  if (read.data) return { is: 'item', read: read.data, reload: read.reload };
  return read.problem ? { is: 'not', failed: !QUIET.has(read.problem.status) } : { is: 'waiting' };
}

/** Where a workspace's tree has `resource`, as Find & book says it: the groups above it, the top one first. */
export function placeIn(nodes: readonly Schemas['NodeOut'][], resource: string): string[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const path: string[] = [];
  let group = nodes.find((node) => node.resource_id === resource)?.parent_id;
  while (group) {
    const node = byId.get(group);
    byId.delete(group); // never the same group twice
    if (node?.label) path.unshift(node.label);
    group = node?.parent_id;
  }
  return path;
}

/** What the item is and, beside it where there is room, what the person can do about it. */
const Top = styled('div')(({ theme }) => ({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  alignItems: 'start',
  gap: 16,
  [theme.breakpoints.down('sm')]: { gap: 12 },
  [theme.breakpoints.up('lg')]: {
    '&:not(:has(> :empty))': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
  },
  '& > :empty': { display: 'none' },
}));

const usePhone = () => useMediaQuery((theme: Theme) => theme.breakpoints.down('sm'), { noSsr: true });

export function ItemPage(props: {
  /** Equipment's workspace. */
  workspace: string;
  resource: Resource;
  /** Its category's name, its picture's file and its place, as the page read them. */
  category: string | null;
  picture: string | null;
  path: readonly string[];
  /** Its description and fields; null without any. */
  details: ReactNode;
  item: Exclude<ItemState, { is: 'not' }>;
  /** Whether the person may book in Equipment's workspace (a hint). */
  canBook: boolean;
  /** Whether it's out or overdue. */
  handover: ReactNode;
  /** Equipment's agenda of the item, without the booking type `hidden`. */
  agenda(hidden: string | null): ReactNode;
  /** Something changed: the page reads all of it again. */
  onChanged(): void;
}) {
  const { t, zone } = useI18n();
  const phone = usePhone();
  const { resource } = props;
  const read = props.item.is === 'item' ? props.item.read : null;
  return (
    <>
      <Top>
        <ItemHead
          file={props.picture}
          name={resource.name}
          category={resource.resource_type_id}
          categoryName={props.category}
          categories={read?.data.allCategories}
          path={props.path}
          capacity={Number(resource.capacity)}
        >
          {!phone && props.details}
        </ItemHead>
        {read ? (
          <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 1.5 }}>
            {zone !== read.data.zone && (
              <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                {t('app.equipment.item.zone', { zone: read.data.zone })}
              </Typography>
            )}
            <InEquipmentZone zone={read.data.zone}>
              {props.handover}
              <ItemNow {...props} read={read} />
              {read.data.can.admin && <LinkButton data={read.data} resource={resource} />}
            </InEquipmentZone>
          </Box>
        ) : (
          <Waiting />
        )}
      </Top>
      {phone && read && props.details && <Card sx={{ mt: 1.5, px: 2, py: 1.5 }}>{props.details}</Card>}
      {read && (
        <InEquipmentZone zone={read.data.zone}>
          {props.agenda(read.data.maintenanceType)}
          <AtTheDesk
            workspace={props.workspace}
            data={read.data}
            item={{ id: resource.id, name: resource.name, capacity: Number(resource.capacity) }}
            onChanged={props.onChanged}
          />
        </InEquipmentZone>
      )}
    </>
  );
}

/** For Equipment's admins: the item's booking link, for people without an account. */
function LinkButton(props: { data: EquipmentData; resource: Resource }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const { id, name, resource_type_id } = props.resource;
  const category = props.data.allCategories.find((each) => each.id === resource_type_id);
  return (
    <div>
      <Button startIcon={<LinkOutlined />} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {t('app.equipment.links.action')}
      </Button>
      {open && (
        <BookingLinkDialog
          target={{ kind: 'item', id, name }}
          categoryApproval={category?.approval ?? false}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

/** Where "Book" and its times will stand. */
function Waiting() {
  const { t } = useI18n();
  return (
    <Card aria-busy="true" sx={{ p: 2, maxWidth: '46rem' }}>
      <span className="visually-hidden">{t('app.loading')}</span>
      <Skeleton width="34%" />
      <Skeleton height={52} />
      <Skeleton height={52} />
      <Skeleton width={72} height={52} />
    </Card>
  );
}

/** What of the item is out of service, what the person needs to book it, and "Book"; nothing when there is none. */
function ItemNow(props: Parameters<typeof ItemPage>[0] & { read: ItemRead }) {
  const { t, tag } = useI18n();
  const { data, item } = props.read;
  const { resource } = props;
  const capacity = Number(resource.capacity);
  const category = data.categories.find((each) => each.id === item.category_id);
  const today = useWorkspaceToday(data.zone);
  // Its last day in use, in Equipment's zone: after it, the page no longer offers it.
  const lastDay = resource.active_until ?? null;
  const retired = lastDay !== null && today !== null && lastDay < today;
  // A hint: the server decides. Desk staff book for someone who has the qualification.
  const mayBook = props.canBook && (!item.qualification_required || item.qualified || data.can.forOthers);
  return (
    <>
      <OutOfServiceLines entries={item.out_of_service} capacity={capacity} />
      {item.qualification_required && (
        <IconLine icon={SchoolOutlined}>
          {t(item.qualified ? 'app.equipment.item.qualified' : 'app.equipment.item.needsQualification')}
        </IconLine>
      )}
      {retired && (
        <Notice kind="info">{t('app.equipment.item.retired', { date: formatDay(nextDay(lastDay), tag) })}</Notice>
      )}
      {mayBook && category && !retired && (
        <BookWhenOpen
          workspace={props.workspace}
          data={data}
          category={category}
          calendar={resource.calendar_id ?? category.calendarId}
          item={{ id: resource.id, name: resource.name, category: category.id, capacity }}
          onBooked={props.onChanged}
        />
      )}
    </>
  );
}

/** "Out of service until reopened", "2 of 5 out of service from … until …", each with the desk's note. */
function OutOfServiceLines(props: { entries: readonly OutOfService[]; capacity: number }) {
  const { t, tag, zone } = useI18n();
  if (props.entries.length === 0) return null;
  const at = (instant: string) =>
    new Intl.DateTimeFormat(tag, { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(instant));
  return (
    <Notice kind="warning" className="equipment-out-of-service">
      {props.entries.map((entry) => {
        const count = Number(entry.amount);
        const params = {
          started: String(Date.parse(entry.start) <= Date.now()),
          open: String(entry.until_reopened),
          start: at(entry.start),
          end: at(entry.end),
          count,
          capacity: props.capacity,
        };
        return (
          <Box key={entry.booking_id} sx={{ '& + &': { mt: 1 } }}>
            <Typography sx={{ fontWeight: 600 }}>
              {t(count < props.capacity ? 'app.equipment.item.outSome' : 'app.equipment.item.outAll', params)}
            </Typography>
            {entry.note && (
              <Typography sx={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>{entry.note}</Typography>
            )}
          </Box>
        );
      })}
    </Notice>
  );
}

/** `BookIt` once the item's opening hours and its free ones are read: the time it starts at keeps to them. */
function BookWhenOpen(
  props: Omit<Parameters<typeof BookIt>[0], 'hours' | 'free' | 'day' | 'onLastFree'> & {
    workspace: string;
    calendar: string | null;
  },
) {
  const { workspace, calendar, onBooked, ...rest } = props;
  const { library } = useClients();
  const { zone } = props.data;
  const { id } = props.item;
  const { bookingType, minuteStep: step } = props.category;
  const [search] = useSearchParams();
  const [day] = useState(() => {
    const named = linkedDay(`?${search.toString()}`);
    return named !== null && named > localOf(new Date().toISOString(), zone).day ? named : null;
  });
  const read = useApi(
    async (signal) => {
      // Read again on that day or after it: from then on.
      const ahead = day !== null && day > localOf(new Date().toISOString(), zone).day ? day : null;
      const hours = await openHoursOf(library, calendar, zone, ahead, signal);
      const first = openingTimes(zone, step, ahead, Date.now(), hours);
      const item = { workspace, id, bookingType, step };
      const free = await freeHoursOf(library, item, first, zone, ahead !== null, signal);
      return { day: ahead, hours, free };
    },
    [library, workspace, id, bookingType, step, calendar, zone, day],
  );
  if (!read.data) return <Waiting />;
  const booked = () => {
    onBooked();
    read.reload();
  };
  return <BookIt {...rest} {...read.data} onBooked={booked} onLastFree={read.reload} />;
}

/**
 * A time to book it, in Equipment's zone, and "Book", which opens Equipment's dialog at that time. It starts with the
 * time searched for on Find & book, or on the day Rooms shows, when the page under it has one; else, or then, with the
 * first hour that is free. On a phone the time is in short words, as on Find & book, and pressing it shows its days and
 * times: so "Book" is in view.
 */
function BookIt(props: {
  data: EquipmentData;
  category: EquipmentCategory;
  item: { id: string; name: string; category: string; capacity: number };
  /** The day the address names, when it is one to come; else null. */
  day: string | null;
  /** The item's opening hours, from that day or now on. */
  hours: OpenHours;
  /** When an hour of it is free, from then on (`freeHoursOf`). */
  free: readonly string[];
  onBooked(): void;
  /** Of `free`, one at most is left: the page has been open for long. */
  onLastFree(): void;
}) {
  const { t, tag } = useI18n();
  const phone = usePhone();
  const { data, category, day, hours, free } = props;
  const zone = data.zone;
  const [search] = useSearchParams();
  /** The time the person picked here; null: the one searched for, else the default. Those move on when they pass. */
  const [picked, setPicked] = useState<Times | null>(null);
  const now = Date.now();
  const times =
    picked ??
    searchedTimes(search, zone, now) ??
    firstFree(free, zone, now) ??
    openingTimes(zone, category.minuteStep, day, now, hours);
  const [, setPassed] = useState(0);
  /** Whether a phone shows the days and times. */
  const [changing, setChanging] = useState(false);
  const fields = useId();
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<{ booking: Booking; series?: SeriesMade | undefined } | null>(null);

  const { start, end, errors } = spanOf(times, zone, now);
  const startError = errors.start && t(errors.start);
  const endError = errors.end && t(errors.end);
  const wrong = startError ?? endError;
  const ready = start !== null && end !== null && !wrong;
  useWhenPassed(start, () => {
    setPassed((count) => count + 1);
    if (free.filter((at) => Date.parse(at) > Date.now()).length <= 1) props.onLastFree();
  });

  return (
    <Card variant="outlined" sx={{ display: 'grid', gap: { xs: 1.5, sm: 2 }, maxWidth: '46rem', p: 2 }}>
      <FieldGroup name="when" legend={t('app.equipment.item.when')}>
        {phone && (
          <div>
            <Button
              fullWidth
              color={wrong ? 'error' : 'inherit'}
              startIcon={<CalendarMonthOutlined />}
              endIcon={<ExpandMoreRounded sx={{ transform: changing ? 'rotate(180deg)' : 'none' }} />}
              aria-expanded={changing}
              aria-controls={fields}
              onClick={() => setChanging(!changing)}
              sx={{ textAlign: 'start', whiteSpace: 'normal', '& > :last-child': { ml: 'auto' } }}
            >
              {/* What is wrong is said once: here, or under the field it is about. */}
              {start === null || end === null || (wrong && !changing) ? wrong : shortSpan(tag, zone, start, end)}
            </Button>
          </div>
        )}
        <Box
          id={fields}
          hidden={phone && !changing}
          sx={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(20rem, 100%), 1fr))',
            gap: 2,
            mt: phone ? 2 : 0,
            '&[hidden]': { display: 'none' },
          }}
        >
          <DayAndTime
            name="start"
            dayLabel={t('app.equipment.find.startDay')}
            timeLabel={t('app.equipment.find.startTime')}
            day={times.startDay}
            time={times.startTime}
            step={category.minuteStep}
            error={startError}
            required
            onChange={(next) => setPicked(startMoved(times, next, zone))}
          />
          <DayAndTime
            name="end"
            dayLabel={t('app.equipment.find.endDay')}
            timeLabel={t('app.equipment.find.endTime')}
            day={times.endDay}
            time={times.endTime}
            step={category.minuteStep}
            error={endError}
            required
            onChange={(next) => setPicked({ ...times, endDay: next.day, endTime: next.time })}
          />
        </Box>
      </FieldGroup>
      <Actions>
        <Button
          variant="contained"
          color="primary"
          disabled={!ready}
          onClick={() => setOpen(true)}
          sx={{ width: { xs: '100%', sm: 'auto' }, px: 3 }}
        >
          {t('app.equipment.item.book')}
        </Button>
      </Actions>
      {done && <Booked {...done} name={props.item.name} />}
      {open && start !== null && end !== null && (
        <BookDialog
          data={data}
          item={props.item}
          start={start}
          end={end}
          amount={1}
          onBooked={(booking, series) => {
            setDone({ booking, series });
            setOpen(false);
            props.onBooked();
          }}
          onRefused={props.onBooked}
          onClose={() => setOpen(false)}
        />
      )}
    </Card>
  );
}

// --- for desk staff ---------------------------------------------------------------------------------------------------

interface Listed {
  items: Booking[];
  allowed: Record<string, readonly string[]>;
  users: Map<string, string>;
}

interface DeskLoans {
  /** Out now, the overdue first, by when they are due back. */
  out: Booking[];
  overdue: ReadonlySet<string>;
  /** Confirmed, of a category handed over, not checked out, starting today or begun and not over. */
  handOver: Booking[];
  allowed: Record<string, readonly string[]>;
  users: Map<string, string>;
  /** The other items of the loans out, by id: a return takes them back too, and says so. */
  others: Map<string, DeskItem>;
}

async function readListed(
  library: ApiClient,
  query: {
    workspace_id: string;
    resource_id: string;
    overdue?: boolean;
    from?: string;
    to?: string;
    status?: ['confirmed'];
  },
  signal: AbortSignal,
): Promise<Listed> {
  const found: Listed = { items: [], allowed: {}, users: new Map() };
  let cursor: string | null = null;
  for (let read = 0; read < MAX_PAGES; read += 1) {
    const page: Schemas['BookingPage'] = await unwrap(
      library.GET('/v1/bookings', {
        params: { query: { ...query, include: 'allowed,users', ...(cursor ? { cursor } : {}) } },
        signal,
      }),
    );
    found.items.push(...page.items);
    Object.assign(found.allowed, page.allowed ?? {});
    for (const user of page.users ?? []) found.users.set(user.id, user.display_name);
    cursor = page.next_cursor ?? null;
    if (cursor === null) break;
  }
  return found;
}

async function readDeskLoans(
  library: ApiClient,
  workspace: string,
  resource: string,
  data: EquipmentData,
  signal: AbortSignal,
): Promise<DeskLoans> {
  const now = new Date().toISOString();
  const tomorrow = nextDay(localOf(now, data.zone).day);
  const to = instantOf(tomorrow, '00:00', data.zone);
  // The loans out: begun, or checked out at most a day before their start, so each overlaps today or tomorrow.
  const loansTo = new Date(
    Math.max(Date.parse(instantOf(nextDay(tomorrow), '00:00', data.zone)), Date.now() + CHECK_OUT_AHEAD_MS),
  ).toISOString();
  const asked = { workspace_id: workspace, resource_id: resource };
  const [current, late] = await Promise.all([
    readListed(library, { ...asked, from: now, to: loansTo, status: ['confirmed'] }, signal),
    readListed(library, { ...asked, overdue: true }, signal),
  ]);
  const handed = new Set(data.categories.filter((each) => each.handover !== 'none').map((each) => each.bookingType));
  const lateIds = new Set(late.items.filter((booking) => !booking.returned_at).map((booking) => booking.id));
  const seen = new Set<string>();
  const out = [...late.items, ...current.items].filter((booking) => {
    if (!booking.checked_out_at || booking.returned_at || seen.has(booking.id)) return false;
    seen.add(booking.id);
    return true;
  });
  out.sort((a, b) => Number(lateIds.has(b.id)) - Number(lateIds.has(a.id)) || Date.parse(a.end) - Date.parse(b.end));
  const handOver = current.items
    .filter(
      (booking) =>
        booking.status === 'confirmed' &&
        handed.has(booking.booking_type_id) &&
        !booking.checked_out_at &&
        !booking.returned_at &&
        Date.parse(booking.start) < Date.parse(to),
    )
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const otherIds = out.flatMap((booking) =>
    booking.resources.map((allocation) => allocation.resource_id).filter((id) => id !== resource),
  );
  return {
    out,
    overdue: lateIds,
    handOver,
    allowed: { ...current.allowed, ...late.allowed },
    users: new Map([...current.users, ...late.users]),
    others: otherIds.length > 0 ? await readDeskItems(library, otherIds, signal) : new Map(),
  };
}

interface DeskProps {
  workspace: string;
  data: EquipmentData;
  item: { id: string; name: string; capacity: number };
  onChanged(): void;
}

/** What desk staff do with the item here: hand it over and take it back, and take it out of service, each who may. */
function AtTheDesk(props: DeskProps) {
  const { t } = useI18n();
  const { data, item } = props;
  const section = useSectionHeading();
  const heading = useId();
  const takesOut = data.can.outage && data.maintenanceType !== null;
  if (!data.can.desk && !takesOut) return null;
  return (
    <Box component="section" aria-labelledby={heading} sx={{ mt: 4 }}>
      <Typography variant={section} id={heading} sx={{ mb: 2 }}>
        {t('app.equipment.item.desk')}
      </Typography>
      {data.can.desk && <ToHandOver {...props} />}
      {takesOut && <TakeOutOfService data={data} item={item} onTaken={props.onChanged} />}
    </Box>
  );
}

/** The item's loans that are out, and those to hand over today. */
function ToHandOver(props: DeskProps) {
  const { t } = useI18n();
  const { library, products } = useClients();
  const { data, item } = props;
  const section = useSectionHeading();
  const read = useApi(
    (signal) => readDeskLoans(library, props.workspace, item.id, data, signal),
    [library, props.workspace, item.id, data],
  );
  /** Returned loans whose outage is still to take: kept in the list until it's done or left, as on the desk. */
  const [kept, setKept] = useState<ReadonlyMap<string, { booking: Booking; late: boolean }>>(new Map());
  const changed = () => {
    read.reload();
    props.onChanged();
  };
  const done = (id: string) => {
    setKept((now) => {
      const next = new Map(now);
      next.delete(id);
      return next;
    });
    changed();
  };
  const found = read.data;
  const { visitors } = useVisitors(found && [...found.out, ...found.handOver]);
  const items = new Map([...(found?.others ?? []), [item.id, { name: item.name, capacity: item.capacity }]]);
  const out = found
    ? [
        ...found.out.map((booking) => ({ booking, late: found.overdue.has(booking.id) })),
        ...[...kept.values()].filter((each) => !found.out.some((booking) => booking.id === each.booking.id)),
      ]
    : [];
  return (
    <>
      {read.problem && !found && <Notice kind="error">{t('app.equipment.item.deskFailed')}</Notice>}
      {read.loading && !found && (
        <Typography aria-busy="true" sx={{ color: 'text.secondary' }}>
          {t('app.loading')}
        </Typography>
      )}
      {found && (
        <>
          <DeskList
            level={section === 'h3' ? 4 : 3}
            title={t('app.equipment.item.onLoan')}
            none={t('app.equipment.item.noneOnLoan')}
          >
            {out.map(({ booking, late }) => (
              <LoanRow
                key={booking.id}
                zone={data.zone}
                item={item}
                booking={booking}
                late={late}
                read={found}
                visitors={visitors}
              >
                <ReturnLoan
                  library={library}
                  products={products}
                  booking={booking}
                  items={items}
                  only={item.id}
                  onReturned={() => setKept((now) => new Map(now).set(booking.id, { booking, late }))}
                  onDone={() => done(booking.id)}
                  onStale={changed}
                />
              </LoanRow>
            ))}
          </DeskList>
          <DeskList
            level={section === 'h3' ? 4 : 3}
            title={t('app.equipment.item.handOver')}
            none={t('app.equipment.item.noHandOver')}
          >
            {found.handOver.map((booking) => (
              <LoanRow
                key={booking.id}
                zone={data.zone}
                item={item}
                booking={booking}
                late={false}
                read={found}
                visitors={visitors}
              >
                <HandoverActions
                  aside
                  library={library}
                  booking={booking}
                  allowed={found.allowed[booking.id] ?? []}
                  onDone={changed}
                  onStale={changed}
                />
              </LoanRow>
            ))}
          </DeskList>
        </>
      )}
    </>
  );
}

/** A loan of the item with its person and when, and its button (`children`): Return or Check out. */
function LoanRow(props: {
  zone: string;
  item: { id: string; name: string };
  booking: Booking;
  late: boolean;
  read: DeskLoans;
  visitors: Visitors;
  children: ReactNode;
}) {
  const { t, tag } = useI18n();
  const { booking, zone } = props;
  const whose = booking.booked_for ?? booking.created_by ?? '';
  const amount = booking.resources.find((each) => each.resource_id === props.item.id)?.amount ?? null;
  const at = (instant: string) =>
    new Intl.DateTimeFormat(tag, { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(instant));
  return (
    <LoanLine
      booking={booking}
      title={
        amount !== null && amount !== 1
          ? t('app.equipment.desk.units', { count: amount, item: props.item.name })
          : props.item.name
      }
      person={personOf(t, whose, props.read.users.get(whose), props.visitors.get(booking.id)) ?? t('app.names.unknown')}
      when={
        props.late
          ? t('app.equipment.desk.overdueSince', { when: at(booking.end) })
          : booking.checked_out_at
            ? t('app.equipment.desk.dueAt', { when: at(booking.end) })
            : formatWhen(booking.start, booking.end, tag, zone)
      }
      late={props.late}
    >
      {props.children}
    </LoanLine>
  );
}
