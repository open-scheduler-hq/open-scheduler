/**
 * Find & book (M10 spec §6.3), Equipment's home: a time, a category, a site and how many; the items by category with
 * what is free of each then, or the sentences a booking of it would be refused or warned with; and "Book".
 *
 * - The time is picked in Equipment's zone. It starts at the first full step from now (the category's `minuteStep`;
 *   without a category, the coarsest) whose hour lies within the opening hours (§6.2): the category's, without one any
 *   category's, read for the next 31 days; a link's `?date=` of another day starts at that day's first such step. With
 *   no opening hours to keep to (a category without any, hours that can't be read, or none open then) it is the next
 *   full step, and a linked day's 09:00. An item's own hours aren't read for it: at a time it is closed the list says
 *   so, item by item.
 * - A time that is over, or an end not after the start, is said beside the field and asks nothing; so is a start the
 *   server says is over (its clock ahead of the browser's). While the page stays open, a start that passes is said
 *   over then; one still the default (nobody picked another) moves to the next step instead.
 * - Every choice is kept in the address (`date`, `from`, `until`, `to`, `category`, `site`, `amount`, `all`), so a
 *   reload or a shared link shows the same list.
 * - "Only what is free" is on at first; when nothing is free then, the list shows everything with its reasons.
 * - Desk staff keep "Book" on an item refused to them only for their own missing qualification: they book it for
 *   someone who has it (`BookDialog` then requires "For"). The server's "only what is free" leaves such items out, so
 *   for desk staff the page asks for everything and keeps what they may book itself.
 * - "Describe it" (§10), when the organization's AI books: the draft's time is written into the page's own fields first,
 *   so a time that is over or off the category's step is seen and fixed there, with the item's category. The item is
 *   the first the draft names (more are said to be left out, as the dates after a repeat's first are), booked in its
 *   own category whatever type the draft carries, Maintenance too, as many as the description says, else one (an
 *   earlier search's number doesn't carry over). The dialog opens filled in, the description its note, only once its
 *   own dry run allows it (`checkFirst`); otherwise a sentence under the field says why: no item named, one no longer
 *   offered or of no category here, a time that is over, or the dry run's own refusal.
 */
import type { ApiClient, Booking, Problem, Schemas, Translator } from '@open-scheduler/core';
import { useEffect, useId, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { formatDay } from '../../admin/numbers';
import { problemOf, unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import type { AiProposeOut } from '../../api/types';
import { useApi } from '../../api/use-api';
import { useImages } from '../../api/use-images';
import { usePaged } from '../../api/use-paged';
import { useI18n } from '../../i18n/provider';
import { BookIt } from '../../pages/book-it';
import { MAX_PAGES } from '../../reads/pages';
import { useClients } from '../../session/session';
import { Loaded, ShowMore } from '../../ui/loaded';
import { Page } from '../../ui/page';
import type { BuiltinPageProps } from '../builtin';
import { instantOf, localOf } from '../times';
import { BookDialog, type BookItem, checkFirst, InEquipmentZone } from './book';
import { type EquipmentData, linkedDay, useEquipment } from './data';

type FoundItem = components['schemas']['FoundItem'];
type FoundPage = components['schemas']['FoundPage'];

const PAGE = 20;
const HOUR_MS = 3_600_000;
const DAY_MINUTES = 1440;
/** Where a link to another day starts. */
const LINKED_START = '09:00';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const REFUSED = 'booking.refused';

interface Choice {
  startDay: string;
  startTime: string;
  endDay: string;
  endTime: string;
  /** A category's id, or '' for all. */
  category: string;
  /** A site's id, or '' for all. */
  site: string;
  /** How many, or '' for a booking's usual amount. */
  amount: string;
  /** Whether everything shows, not only what is free. */
  all: boolean;
}

const pad = (value: number) => String(value).padStart(2, '0');
const clock = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

function nextDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

/** A time a calendar is open, as the library's working time gives it. */
export interface Span {
  start: string;
  end: string;
}

/** Opening hours to keep to: each calendar's spans; null for none (open at any time). */
export type OpenHours = readonly (readonly Span[])[] | null;

const iso = (at: number) => new Date(at).toISOString();

/** The first instant at or after `at` whose time in `zone` is on the grid of `step` minutes from midnight. */
function onStep(at: number, step: number, zone: string): number {
  const local = localOf(iso(at), zone); // to the minute: a second past it is the next step's
  const [hours = 0, minutes = 0] = local.time.split(':').map(Number);
  let day = local.day;
  let next = Math.ceil((hours * 60 + minutes) / step) * step;
  for (let tries = 0; tries <= DAY_MINUTES; tries += 1) {
    if (next >= DAY_MINUTES) {
      day = nextDay(day);
      next = 0;
    }
    const found = Date.parse(instantOf(day, clock(next), zone));
    if (found >= at) return found;
    next += step;
  }
  return at;
}

/** A calendar's spans in order, those that touch (one day's end, the next day's start) joined. */
function joined(spans: readonly Span[]): [number, number][] {
  const sorted = spans
    .map((span): [number, number] => [Date.parse(span.start), Date.parse(span.end)])
    .sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [start, end] of sorted) {
    const last = out.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}

/** The first start on the step grid, at or after `from` and before `before`, whose hour one calendar is open for. */
function firstOpen(hours: readonly (readonly Span[])[], from: number, before: number, step: number, zone: string) {
  let first: number | null = null;
  for (const spans of hours) {
    for (const [open, close] of joined(spans)) {
      if (close <= from) continue;
      const start = onStep(Math.max(from, open), step, zone);
      if (start >= before || (first !== null && start >= first)) break;
      if (start + HOUR_MS <= close) {
        first = start;
        break;
      }
    }
  }
  return first;
}

/**
 * The start and end a page opens with, for steps of `step` minutes: an hour from the next step, or from the first
 * whose hour `hours` are open for; `linked`: a day a link names, from its first such step, else its 09:00.
 */
export function openingTimes(zone: string, step: number, linked: string | null, now: number, open: OpenHours = null) {
  const today = localOf(iso(now), zone);
  let start: string;
  if (linked && linked !== today.day) {
    const midnight = (day: string) => Date.parse(instantOf(day, '00:00', zone));
    const first = open ? firstOpen(open, midnight(linked), midnight(nextDay(linked)), step, zone) : null;
    start = first === null ? instantOf(linked, LINKED_START, zone) : iso(first);
  } else {
    const [hours = 0, minutes = 0] = today.time.split(':').map(Number);
    const next = (Math.floor((hours * 60 + minutes) / step) + 1) * step;
    const plain =
      next >= DAY_MINUTES
        ? instantOf(nextDay(today.day), clock(next - DAY_MINUTES), zone)
        : instantOf(today.day, clock(next), zone);
    const first = open ? firstOpen(open, Date.parse(plain), Number.POSITIVE_INFINITY, step, zone) : null;
    start = first === null ? plain : iso(first);
  }
  const from = localOf(start, zone);
  const to = localOf(iso(Date.parse(start) + HOUR_MS), zone);
  return { startDay: from.day, startTime: from.time, endDay: to.day, endTime: to.time };
}

/** How far ahead a page's first time looks for opening hours. */
const LOOK_AHEAD_MS = 31 * 24 * HOUR_MS;

/** The working time of the categories' calendars in the 31 days from `from`, by calendar; one not read is left out. */
async function readOpeningHours(
  library: ApiClient,
  data: EquipmentData,
  from: number,
  signal: AbortSignal,
): Promise<ReadonlyMap<string, readonly Span[]>> {
  const ids = new Set(data.categories.flatMap((item) => (item.calendarId === null ? [] : [item.calendarId])));
  const read = new Map<string, readonly Span[]>();
  await Promise.all(
    [...ids].map(async (id) => {
      try {
        const found = await unwrap(
          library.GET('/v1/calendars/{calendar_id}/working-time', {
            params: { path: { calendar_id: id }, query: { from: iso(from), to: iso(from + LOOK_AHEAD_MS) } },
            signal,
          }),
        );
        read.set(id, found.working);
      } catch {
        // Not read: a time of its categories keeps to no opening hours, as one without any.
      }
    }),
  );
  return read;
}

/**
 * The opening hours a first time keeps to: the category's, without one (or an unknown one) any category's; null when
 * one of them has none, or they weren't read.
 */
function hoursFor(data: EquipmentData, category: string, read: ReadonlyMap<string, readonly Span[]>): OpenHours {
  const chosen = data.categories.filter((item) => item.id === category);
  const ids = new Set<string>();
  for (const item of chosen.length > 0 ? chosen : data.categories) {
    if (item.calendarId === null || !read.has(item.calendarId)) return null;
    ids.add(item.calendarId);
  }
  return ids.size > 0 ? [...ids].map((id) => read.get(id) ?? []) : null;
}

/**
 * The categories' opening hours from now on (from a linked day's start), once `data` is read; undefined until then.
 * They only refine the first time: when they can't be had, none (the page never waits on them for good).
 */
function useOpeningHours(data: EquipmentData | undefined, linked: string | null) {
  const { library } = useClients();
  return useApi(
    async (signal): Promise<ReadonlyMap<string, readonly Span[]> | undefined> => {
      if (!data) return undefined;
      try {
        const now = Date.now();
        const from =
          linked && linked !== localOf(iso(now), data.zone).day
            ? Date.parse(instantOf(linked, '00:00', data.zone))
            : now;
        return await readOpeningHours(library, data, from, signal);
      } catch {
        return new Map();
      }
    },
    [library, data, linked],
  ).data;
}

/** The instant of a day and a time in `zone`; null for an incomplete one. */
export function instantOrNull(day: string, time: string, zone: string): string | null {
  if (!DAY.test(day) || !TIME.test(time)) return null;
  try {
    return instantOf(day, time, zone);
  } catch {
    return null;
  }
}

function readChoice(search: URLSearchParams, defaults: ReturnType<typeof openingTimes>, data: EquipmentData): Choice {
  const day = (key: string, fallback: string) => {
    const value = search.get(key);
    return value && DAY.test(value) ? value : fallback;
  };
  const time = (key: string, fallback: string) => {
    const value = search.get(key);
    return value && TIME.test(value) ? value : fallback;
  };
  const category = search.get('category') ?? '';
  const site = search.get('site') ?? '';
  const amount = search.get('amount') ?? '';
  return {
    startDay: day('date', defaults.startDay),
    startTime: time('from', defaults.startTime),
    endDay: day('until', defaults.endDay),
    endTime: time('to', defaults.endTime),
    category: data.categories.some((item) => item.id === category) ? category : '',
    site: data.sites.some((item) => item.id === site) ? site : '',
    amount: /^\d+$/.test(amount) && Number(amount) > 0 ? amount : '',
    all: search.get('all') === '1',
  };
}

function addressOf(choice: Choice): URLSearchParams {
  const search = new URLSearchParams({
    date: choice.startDay,
    from: choice.startTime,
    until: choice.endDay,
    to: choice.endTime,
  });
  if (choice.category) search.set('category', choice.category);
  if (choice.site) search.set('site', choice.site);
  if (choice.amount) search.set('amount', choice.amount);
  if (choice.all) search.set('all', '1');
  return search;
}

/** The longest wait a browser's timer takes. */
const MAX_WAIT_MS = 2 ** 31 - 1;

/** Calls `passed` once `instant` is over (a time shown on a page that stays open); null, or already over: never. */
export function useWhenPassed(instant: string | null, passed: () => void): void {
  const latest = useRef(passed);
  latest.current = passed;
  useEffect(() => {
    if (instant === null) return;
    const wait = Date.parse(instant) - Date.now();
    if (wait < 0 || wait >= MAX_WAIT_MS) return;
    // A millisecond after it: then it is over.
    const timer = window.setTimeout(() => latest.current(), wait + 1);
    return () => window.clearTimeout(timer);
  }, [instant]);
}

/** Whether the server refused a time as over (`value.invalid`, reason `past`, on `start`): a browser clock behind. */
export function saysOver(problem: Problem | null): boolean {
  return (problem?.errors ?? []).some(
    (error) => error.code === 'value.invalid' && error.params.reason === 'past' && error.path.at(-1) === 'start',
  );
}

const TIME_KEYS = [
  ['date', 'startDay'],
  ['from', 'startTime'],
  ['until', 'endDay'],
  ['to', 'endTime'],
] as const;

/** The coarsest step of the categories, in minutes. */
const coarsest = (data: EquipmentData) => Math.max(1, ...data.categories.map((item) => item.minuteStep));

export function FindPage(props: BuiltinPageProps) {
  const equipment = useEquipment(props.workspace);
  const [search] = useSearchParams();
  // The day the address names as the page opens: the page writes its own `date` after.
  const [linked] = useState(() => linkedDay(`?${search.toString()}`));
  const hours = useOpeningHours(equipment.data, linked);
  return (
    <Page title={props.title}>
      <Loaded
        loading={(equipment.loading && !equipment.data) || (equipment.data !== undefined && hours === undefined)}
        problem={equipment.problem}
        reload={equipment.reload}
      >
        {equipment.data && hours && (
          <InEquipmentZone zone={equipment.data.zone}>
            <Finder
              data={equipment.data}
              hours={hours}
              linked={linked}
              organization={props.organization}
              workspace={props.workspace}
            />
          </InEquipmentZone>
        )}
      </Loaded>
    </Page>
  );
}

/** What the booking dialog opens on: from the list, the item and what is free of it; from a description, its own. */
interface Opening {
  item: BookItem;
  left?: number;
  described?: { start: string; end: string; amount: number; note?: string; intro?: string };
}

function Finder(props: {
  data: EquipmentData;
  /** The categories' opening hours, by calendar. */
  hours: ReadonlyMap<string, readonly Span[]>;
  linked: string | null;
  organization: string;
  workspace: string;
}) {
  const { t } = useI18n();
  const { products } = useClients();
  const { data, linked } = props;
  const [search, setSearch] = useSearchParams();
  const [defaults, setDefaults] = useState(() => {
    const category = data.categories.find((item) => item.id === search.get('category'));
    const step = category?.minuteStep ?? coarsest(data);
    return openingTimes(data.zone, step, linked, Date.now(), hoursFor(data, category?.id ?? '', props.hours));
  });
  const choice = readChoice(search, defaults, data);
  const category = data.categories.find((item) => item.id === choice.category);
  const step = category?.minuteStep ?? coarsest(data);
  const [, setPassed] = useState(0);

  const start = instantOrNull(choice.startDay, choice.startTime, data.zone);
  const end = instantOrNull(choice.endDay, choice.endTime, data.zone);
  // Once the start passes it is over: said beside the field; a time still the default moves to the next step.
  useWhenPassed(start, () => {
    setPassed((count) => count + 1);
    if (!TIME_KEYS.every(([, key]) => choice[key] === defaults[key])) return;
    const next = openingTimes(data.zone, step, linked, Date.now(), hoursFor(data, choice.category, props.hours));
    setDefaults(next);
    if (TIME_KEYS.some(([name]) => search.has(name))) {
      const moved = new URLSearchParams(search);
      for (const [name, key] of TIME_KEYS) moved.set(name, next[key]);
      setSearch(moved, { replace: true });
    }
  });
  const errors: { start?: string; end?: string } = {};
  if (start === null) errors.start = t('app.equipment.find.incomplete');
  else if (Date.parse(start) < Date.now()) errors.start = t('app.equipment.find.over');
  if (end === null) errors.end = t('app.equipment.find.incomplete');
  else if (start !== null && Date.parse(end) <= Date.parse(start)) errors.end = t('app.equipment.find.endBeforeStart');
  const query =
    start !== null && end !== null && !errors.start && !errors.end
      ? {
          start,
          end,
          ...(choice.category ? { category: choice.category } : {}),
          ...(choice.site ? { site: choice.site } : {}),
          ...(choice.amount ? { amount: Number(choice.amount) } : {}),
          all: choice.all,
        }
      : null;
  const asked = query === null ? null : JSON.stringify(query);

  const change = (next: Partial<Choice>) => {
    const merged = { ...choice, ...next };
    // The end follows the start, keeping the length.
    if ((next.startDay !== undefined || next.startTime !== undefined) && start !== null && end !== null) {
      const moved = instantOrNull(merged.startDay, merged.startTime, data.zone);
      if (moved !== null && Date.parse(end) > Date.parse(start)) {
        const to = localOf(new Date(Date.parse(moved) + Date.parse(end) - Date.parse(start)).toISOString(), data.zone);
        merged.endDay = to.day;
        merged.endTime = to.time;
      }
    }
    setSearch(addressOf(merged), { replace: true });
  };

  const bookable = (item: FoundItem) =>
    item.issues.length === 0 ||
    (data.can.desk && item.qualification_required && item.issues.every((issue) => issue.code === REFUSED));

  const freeOnly = useRef(true); // what the pages after the first ask: the first may fall back to everything
  const [fellBack, setFellBack] = useState(false);
  const found = usePaged<FoundItem>(
    async (cursor, signal) => {
      if (asked === null) return { items: [], next_cursor: null };
      const sent = JSON.parse(asked) as NonNullable<typeof query>;
      const ask = (free: boolean, from: string | null) =>
        unwrap(
          products.GET('/v1/plugins/products/equipment/find', {
            params: {
              query: {
                start: sent.start,
                end: sent.end,
                free,
                ...(sent.category ? { category: sent.category } : {}),
                ...(sent.site ? { site: sent.site } : {}),
                ...(sent.amount ? { amount: sent.amount } : {}),
                ...(from ? { cursor: from } : {}),
                limit: PAGE,
              },
            },
            signal,
          }),
        );
      // The server's `free` leaves out what is refused to the caller, also an item desk staff book for someone
      // qualified: they ask for everything and keep what they may book, reading on until a page is full, as it would.
      const read = async (free: boolean, from: string | null): Promise<FoundPage> => {
        if (!free || !data.can.desk) return ask(free, from);
        const kept: FoundItem[] = [];
        let next = from;
        for (let pages = 0; pages < MAX_PAGES; pages += 1) {
          const page = await ask(false, next);
          kept.push(...page.items.filter(bookable));
          next = page.next_cursor ?? null;
          if (next === null || kept.length >= PAGE) break;
        }
        return { items: kept, next_cursor: next };
      };
      if (cursor !== null) return read(freeOnly.current, cursor);
      let free = !sent.all;
      let page = await read(free, null);
      if (free && page.items.length === 0 && page.next_cursor === null) {
        free = false;
        page = await ask(false, null);
      }
      if (!signal.aborted) {
        freeOnly.current = free;
        setFellBack(!sent.all && !free);
      }
      return page;
    },
    [products, asked],
  );

  // The server's clock says it is over though the browser's doesn't yet: said as the field's own sentence.
  const over = saysOver(found.problem);
  if (over && !errors.start) errors.start = t('app.equipment.find.over');

  const [booking, setBooking] = useState<Opening | null>(null);
  const [done, setDone] = useState<Booking | null>(null);
  const [doneName, setDoneName] = useState('');
  const status = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (done) status.current?.focus();
  }, [done]);
  const opened =
    booking?.described ?? (booking && query ? { start: query.start, end: query.end, amount: query.amount ?? 1 } : null);

  // A description's answer comes after reads: it writes the address as it is then.
  const latest = useRef({ choice, setSearch });
  latest.current = { choice, setSearch };
  const write = (next: Partial<Choice>): Choice => {
    const merged = { ...latest.current.choice, ...next };
    latest.current.setSearch(addressOf(merged), { replace: true });
    return merged;
  };

  return (
    <>
      <Describe
        data={data}
        workspace={props.workspace}
        write={write}
        onStart={() => {
          setDone(null);
          setBooking(null);
        }}
        onOpen={setBooking}
      />
      <FindForm data={data} choice={choice} step={step} errors={errors} onChange={change} />
      {done && (
        <p className="list-note equipment-done" role="status" tabIndex={-1} ref={status}>
          {t(done.status === 'requested' ? 'app.equipment.find.requested' : 'app.equipment.find.booked', {
            name: doneName,
          })}{' '}
          <Link to={`/o/${encodeURIComponent(props.organization)}/bookings/${encodeURIComponent(done.id)}`}>
            {t('app.equipment.find.open')}
          </Link>
        </p>
      )}
      {query !== null && !over && (
        <Loaded loading={found.loading && !found.items} problem={found.problem} reload={found.reload}>
          {!choice.all && !fellBack && <p className="field-hint">{t('app.equipment.find.onlyFreeLine')}</p>}
          {fellBack && <p className="field-hint">{t('app.equipment.find.nothingFree')}</p>}
          <FoundList
            data={data}
            items={found.items ?? []}
            organization={props.organization}
            bookable={bookable}
            onBook={(found) =>
              setBooking({
                item: {
                  id: found.resource_id,
                  name: found.name,
                  category: found.category_id,
                  capacity: found.capacity,
                },
                left: found.left,
              })
            }
          />
          <ShowMore more={found.more} loading={found.loading} onMore={found.showMore} />
        </Loaded>
      )}
      {booking && opened && (
        <BookDialog
          data={data}
          item={booking.item}
          start={opened.start}
          end={opened.end}
          amount={opened.amount}
          {...(booking.left === undefined ? {} : { left: booking.left })}
          {...(booking.described?.note ? { note: booking.described.note } : {})}
          {...(booking.described?.intro ? { intro: booking.described.intro } : {})}
          onBooked={(made) => {
            setDoneName(booking.item.name);
            setDone(made);
            setBooking(null);
            found.reload();
          }}
          onRefused={found.reload}
          onClose={() => setBooking(null)}
        />
      )}
    </>
  );
}

/** Why a described booking of `resource` isn't checked at all, as Find & book's own list would leave it out; or null. */
function whyNot(
  t: Translator['t'],
  tag: string,
  data: EquipmentData,
  resource: Schemas['ResourceOut'],
  start: string,
  end: string,
): string | null {
  if (!data.categories.some((one) => one.id === resource.resource_type_id)) return t('app.equipment.book.noCategory');
  // An item retired before the booking's last day isn't offered (§3.15).
  const lastDay = localOf(new Date(Date.parse(end) - 1).toISOString(), data.zone).day;
  const until = resource.active_until ?? null;
  if (until !== null && until < lastDay) {
    return t('app.equipment.item.retired', { date: formatDay(nextDay(until), tag) });
  }
  if (Date.parse(start) < Date.now()) return t('app.equipment.find.over');
  if (Date.parse(end) <= Date.parse(start)) return t('app.equipment.find.endBeforeStart');
  return null;
}

/**
 * "Describe it" (§10) and, under it, why a draft opened nothing. `write` puts a draft's time, the item's category and
 * how many into the page's address, merged with what it holds then; `onOpen` opens the dialog once its dry run allows.
 * Only the latest draft counts. An item the AI named that the person can't book (the plugin's `unknown_id`: it isn't
 * among theirs, for want of a qualification or as it isn't in the catalogue) is said in Equipment's words, not types.
 */
function Describe(props: {
  data: EquipmentData;
  workspace: string;
  write(next: Partial<Choice>): Choice;
  /** A draft came: the page's "Booked" line and any dialog go. */
  onStart(): void;
  onOpen(opening: Opening): void;
}) {
  const { t, tag, translator } = useI18n();
  const { library, products, ai } = useClients();
  const { data } = props;
  const aiStatus = useApi((signal) => unwrap(ai.GET('/v1/plugins/ai/status', { signal })), [ai]);
  // A refusal's lines are put into words as they're drawn: the plugins' texts can come after it.
  const [said, setSaid] = useState<(string | Problem)[]>([]);
  const asking = useRef(0);
  const latest = useRef(props);
  latest.current = props;

  const drafted = async ({ draft, labels }: AiProposeOut) => {
    if (!draft) return;
    asking.current += 1;
    const asked = asking.current;
    const stale = () => asked !== asking.current;
    setSaid([]);
    latest.current.onStart();
    const from = localOf(draft.start, data.zone);
    const to = localOf(draft.end, data.zone);
    const times = { startDay: from.day, startTime: from.time, endDay: to.day, endTime: to.time };
    // What of the description is left out: the dates after a repeat's first, the items after the first.
    const notes = draft.rule ? [t('app.equipment.find.describeFirstDates')] : [];
    const named = [...new Set(draft.resources.map((one) => one.resource_id))];
    const first = named[0];
    if (first === undefined) {
      latest.current.write(times);
      setSaid([...notes, t('app.equipment.find.describeNoItem')]);
      return;
    }
    const refused = (name: string, reason: string | Problem) =>
      setSaid([...notes, t('app.equipment.find.describeRefused', { name }), reason]);
    let resource: Schemas['ResourceOut'];
    try {
      resource = await unwrap(library.GET('/v1/resources/{resource_id}', { params: { path: { resource_id: first } } }));
    } catch (error) {
      if (stale()) return;
      latest.current.write(times);
      const found = problemOf(error);
      // The draft's own name for it, else "This item": never a sentence without its subject.
      const label = labels?.resources[first] || t('app.equipment.find.describeThisItem');
      if (!found.handled) refused(label, found.problem);
      return;
    }
    if (stale()) return;
    const { name } = resource;
    const capacity = Number(resource.capacity);
    const category = data.categories.find((one) => one.id === resource.resource_type_id);
    const wanted = draft.resources.find((one) => one.resource_id === first)?.amount;
    // How many is the description's, else none: an earlier search's number doesn't carry over to it.
    const written = latest.current.write({
      ...times,
      ...(category ? { category: category.id } : {}),
      amount: capacity > 1 && wanted ? String(Math.max(1, Math.round(wanted))) : '',
    });
    if (named.length > 1) notes.unshift(t('app.equipment.find.describeFirstItem', { name }));
    const start = instantOf(times.startDay, times.startTime, data.zone);
    const end = instantOf(times.endDay, times.endTime, data.zone);
    const reason = whyNot(t, tag, data, resource, start, end);
    if (reason !== null || !category) {
      refused(name, reason ?? t('app.equipment.book.noCategory'));
      return;
    }
    const item: BookItem = { id: resource.id, name, category: category.id, capacity };
    // How many the description says (now the address's too), else one.
    const amount = written.amount ? Number(written.amount) : 1;
    const note = draft.description ?? '';
    let problem: Problem | null;
    try {
      problem = await checkFirst({ library, products }, data, category, { item, start, end, amount, note });
    } catch (error) {
      if (stale()) return;
      const found = problemOf(error);
      if (!found.handled) refused(name, found.problem);
      return;
    }
    if (stale()) return;
    if (problem) {
      refused(name, problem);
      return;
    }
    latest.current.onOpen({
      item,
      described: { start, end, amount, ...(note ? { note } : {}), ...(notes.length ? { intro: notes.join(' ') } : {}) },
    });
  };

  if (aiStatus.data?.booking !== true) return null;
  const lines = said.flatMap((one) => (typeof one === 'string' ? [one] : translator.formatProblem(one).split('\n')));
  return (
    <div className="equipment-describe">
      <BookIt
        workspace={props.workspace}
        label={t('app.equipment.find.describeLabel')}
        placeholder={t('app.equipment.find.describePlaceholder')}
        unclear={(reason) => (reason === 'unknown_id' ? t('app.equipment.find.describeUnknown') : undefined)}
        onDraft={(answer) => void drafted(answer)}
      />
      <div className="equipment-describe-said" role="status">
        {lines.map((line, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the lines are said anew as a whole; two may be alike.
          <p key={index} className="equipment-describe-line">
            {line}
          </p>
        ))}
      </div>
    </div>
  );
}

function FindForm(props: {
  data: EquipmentData;
  choice: Choice;
  step: number;
  errors: { start?: string; end?: string };
  onChange(next: Partial<Choice>): void;
}) {
  const { t } = useI18n();
  const { choice, errors, onChange } = props;
  const id = useId();
  const seconds = props.step * 60;
  return (
    <search className="equipment-find" aria-label={t('app.equipment.find.search')}>
      <div className="equipment-find-times">
        <TimeInput
          label={t('app.equipment.find.startDay')}
          type="date"
          value={choice.startDay}
          error={errors.start}
          errorId={`${id}-start`}
          onChange={(value) => onChange({ startDay: value })}
        />
        <TimeInput
          label={t('app.equipment.find.startTime')}
          type="time"
          step={seconds}
          value={choice.startTime}
          error={errors.start}
          errorId={`${id}-start`}
          showError
          onChange={(value) => onChange({ startTime: value })}
        />
        <TimeInput
          label={t('app.equipment.find.endDay')}
          type="date"
          value={choice.endDay}
          error={errors.end}
          errorId={`${id}-end`}
          onChange={(value) => onChange({ endDay: value })}
        />
        <TimeInput
          label={t('app.equipment.find.endTime')}
          type="time"
          step={seconds}
          value={choice.endTime}
          error={errors.end}
          errorId={`${id}-end`}
          showError
          onChange={(value) => onChange({ endTime: value })}
        />
      </div>
      <div className="equipment-find-filters">
        <div className="field">
          <label htmlFor={`${id}-category`}>{t('app.equipment.find.category')}</label>
          <select
            id={`${id}-category`}
            value={choice.category}
            onChange={(event) => onChange({ category: event.target.value })}
          >
            <option value="">{t('app.equipment.find.allCategories')}</option>
            {props.data.categories.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </div>
        {props.data.sites.length > 0 && (
          <div className="field">
            <label htmlFor={`${id}-site`}>{t('app.equipment.find.site')}</label>
            <select id={`${id}-site`} value={choice.site} onChange={(event) => onChange({ site: event.target.value })}>
              <option value="">{t('app.equipment.find.allSites')}</option>
              {props.data.sites.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="field">
          <label htmlFor={`${id}-amount`}>{t('app.equipment.find.amount')}</label>
          <p id={`${id}-amount-hint`} className="field-hint">
            {t('app.equipment.find.amountHint')}
          </p>
          <input
            id={`${id}-amount`}
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            value={choice.amount}
            aria-describedby={`${id}-amount-hint`}
            onChange={(event) => onChange({ amount: event.target.value })}
          />
        </div>
      </div>
      <label className="equipment-find-switch">
        <input
          type="checkbox"
          role="switch"
          aria-checked={!choice.all}
          checked={!choice.all}
          onChange={(event) => onChange({ all: !event.currentTarget.checked })}
        />{' '}
        {t('app.equipment.find.onlyFree')}
      </label>
    </search>
  );
}

/** A day or a time of the search, with what is wrong with it beside it (`showError`: this one says it). */
function TimeInput(props: {
  label: string;
  type: 'date' | 'time';
  value: string;
  step?: number;
  error: string | undefined;
  errorId: string;
  showError?: boolean;
  onChange(value: string): void;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{props.label}</label>
      <input
        id={id}
        type={props.type}
        value={props.value}
        step={props.step}
        aria-invalid={props.error ? true : undefined}
        aria-describedby={props.error ? props.errorId : undefined}
        onChange={(event) => props.onChange(event.target.value)}
      />
      {props.error && props.showError && (
        <p id={props.errorId} className="field-error">
          {props.error}
        </p>
      )}
    </div>
  );
}

function FoundList(props: {
  data: EquipmentData;
  items: FoundItem[];
  organization: string;
  bookable(item: FoundItem): boolean;
  onBook(item: FoundItem): void;
}) {
  const { t } = useI18n();
  const groups: { category: string; items: FoundItem[] }[] = [];
  for (const item of props.items) {
    const last = groups.at(-1);
    if (last && last.category === item.category_id) last.items.push(item);
    else groups.push({ category: item.category_id, items: [item] });
  }
  return (
    <section className="equipment-found" aria-label={t('app.equipment.find.items')}>
      {props.items.length === 0 && <p>{t('app.equipment.find.none')}</p>}
      {groups.map((group) => (
        <CategoryGroup
          // A category can come twice when a page ends in it: a run is known by its first item.
          key={group.items[0]?.resource_id}
          name={props.data.categories.find((item) => item.id === group.category)?.name ?? ''}
          items={group.items}
          organization={props.organization}
          desk={props.data.can.desk}
          bookable={props.bookable}
          onBook={props.onBook}
        />
      ))}
    </section>
  );
}

function CategoryGroup(props: {
  name: string;
  items: FoundItem[];
  organization: string;
  desk: boolean;
  bookable(item: FoundItem): boolean;
  onBook(item: FoundItem): void;
}) {
  const { t } = useI18n();
  const id = useId();
  return (
    <div className="equipment-found-group">
      <h2 id={id}>{props.name}</h2>
      <ul aria-labelledby={id} className="equipment-found-items">
        {props.items.map((item) => (
          <li key={item.resource_id} className="equipment-item">
            {item.image && <Picture file={item.image} />}
            <div className="equipment-item-text">
              <Link
                className="equipment-item-name"
                to={`/o/${encodeURIComponent(props.organization)}/r/${encodeURIComponent(item.resource_id)}`}
              >
                {item.name}
              </Link>
              {item.path.length > 0 && <span className="equipment-item-place">{item.path.join(' › ')}</span>}
              <Availability item={item} desk={props.desk} t={t} />
            </div>
            {props.bookable(item) && (
              <button type="button" className="button" onClick={() => props.onBook(item)}>
                {t('app.equipment.find.book')}
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * "Free", "2 of 5 free", or the sentences a booking of it then would draw. A rule's refusal (`booking.refused`) of an
 * item that needs a qualification is the qualification's (§6.2), as `bookable` reads it too: it says what is needed,
 * to desk staff that they book it for someone who has it.
 */
function Availability(props: { item: FoundItem; desk: boolean; t: Translator['t'] }) {
  const { item, t } = props;
  const text = (issue: FoundItem['issues'][number]) =>
    item.qualification_required && issue.code === REFUSED
      ? t(props.desk ? 'app.equipment.book.forNeeded' : 'app.equipment.item.needsQualification')
      : t(issue.code, issue.params);
  if (item.issues.length === 0) {
    return (
      <span className="equipment-item-free">
        {item.capacity > 1
          ? t('app.equipment.find.someFree', { left: item.left, capacity: item.capacity })
          : t('app.equipment.find.free')}
      </span>
    );
  }
  return (
    <span className="equipment-item-issues">
      {item.issues.map((issue, index) => (
        // Two issues can share a code (two bookings in the way).
        // biome-ignore lint/suspicious/noArrayIndexKey: the list is the server's, read anew as a whole.
        <span key={`${index}-${issue.code}`} className="equipment-item-issue">
          {text(issue)}
        </span>
      ))}
    </span>
  );
}

/** An item's picture, decorative beside its name. */
function Picture(props: { file: string }) {
  const { library } = useClients();
  const picture = useImages(library);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void picture(props.file).then((found) => {
      if (live) setUrl(found);
    });
    return () => {
      live = false;
    };
  }, [picture, props.file]);
  if (!url) return <span className="equipment-item-picture" aria-hidden="true" />;
  return <img className="equipment-item-picture" src={url} alt="" />;
}
