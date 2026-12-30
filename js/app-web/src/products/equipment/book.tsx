/**
 * Booking an item of Equipment & rooms (M10 spec §6.3), from Find & book and from an item's page: the item, its times
 * (in Equipment's zone), how many when it has several, a note and, for desk staff, for whom. The server's dry run
 * says, as the form changes, what it would refuse or warn of and whether it needs approval; the server decides again
 * when it is sent, so a refusal here doesn't lock the button. A conflict when it is sent (someone else was quicker)
 * keeps the dialog with its sentence and tells the page that its list is stale (`onRefused`); so does the first dry
 * run that says the item was taken since the list was read (a conflict, over capacity, out of service then).
 *
 * Desk staff who lack an item's qualification themselves book it for someone who has it (§6.2): once the dry run
 * refuses them for their own missing qualification, "For" is required. An override of a missing qualification isn't
 * offered here; that is Advanced's.
 *
 * A loan that was handed out, is past its end and isn't back still holds its units, which the engine doesn't count:
 * the dialog reads the item's overdue loans and says so, as Find & book's list does (`products.not_back_yet`).
 *
 * When the dry run says the time is taken and the item has units out of service then (its page's read), so many that
 * what is asked for can't fit, the dialog says it is out of service then, as Find & book's list does, rather than the
 * engine's "already booked". With `editTimes` (Rooms' "Book", the phone's way, and what is drawn in a month) the day and
 * the times are picked in it, over several days a start and an end, in Equipment's zone at the category's step; the dry
 * run runs again as they change.
 *
 * A time within one day can repeat (`repeat.tsx`): then a series is checked and sent. The dry run says how many times
 * that is and which of them aren't possible; the button then books the others, and never leaves any out unsaid: a
 * series sent without that offer is refused as a whole when somebody was quicker, and checked again; one sent with it
 * says which were left out as it was saved (`SeriesMade`).
 *
 * What it says of an item at a time (`useItemCheck`, `CheckLines`) and how it shows both (`What`, `DayAndTimes`) are
 * the form's that changes a booking too (`change.tsx`).
 *
 * "Describe it" on Find & book (§10) opens it only once `checkFirst`, the same dry run, allows it, with the
 * description as its note and a line of what of the description was left out (`intro`).
 */
import CalendarMonthOutlined from '@mui/icons-material/CalendarMonthOutlined';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Typography from '@mui/material/Typography';
import {
  type ApiClient,
  type Booking,
  type BookingPatch,
  dateFormat,
  type Problem,
  type SeriesWrite,
} from '@open-scheduler/core';
import { type ReactNode, type Ref, useEffect, useRef, useState } from 'react';
import { formProblem } from '../../admin/refusal';
import { nextDay } from '../../admin/zoned';
import type { ProductsClient } from '../../api/clients';
import { ApiProblem, problemOf, unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import type { PersonOut } from '../../api/types';
import { useApi } from '../../api/use-api';
import { useI18n, WordsProvider } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { DayField, TimeField } from '../../ui/day-field';
import { FieldGroup, TextAreaField } from '../../ui/field';
import { FormDialog } from '../../ui/form-dialog';
import { Notice } from '../../ui/notice';
import { type BookingIn, type Check, type DryRun, useCheck, useSeriesCheck, withoutNote } from '../parts/use-check';
import { instantOf, localOf, movedAlong } from '../times';
import type { EquipmentCategory, EquipmentData } from './data';
import { DayAndTime } from './day-and-time';
import { lastDayOf, pastLastDay } from './not-offered';
import { CountField, ItemPicture, PlaceLine, toneOf } from './parts';
import { PersonSearch } from './person-search';
import {
  CHOICES,
  firstTime,
  type Line,
  type RepeatChoice,
  RepeatFields,
  refusedCodes,
  repeatEnds,
  repeatRule,
  seriesLines,
  shownDays,
} from './repeat';
import { equipmentWords } from './words';

type OutOfService = components['schemas']['OutOfServiceOut'];

export interface BookItem {
  id: string;
  name: string;
  /** Its category's id (its resource type). */
  category: string;
  capacity: number;
  /** The last day it can be booked, in Equipment's zone; null: always; undefined where the page doesn't know. */
  activeUntil?: string | null;
}

/** What the dialog shows of an item beside its name, when the page has it. */
export interface ItemLook {
  /** Its picture, a file's id. */
  image: string | null;
  /** Where it stands: its site, then the groups under it. */
  path: readonly string[];
}

export const MAX_NOTE = 2000;
/** The refusals of a missing or too short qualification (the products plugin's `products.qualified` rule). */
const QUALIFICATION = new Set(['products.not_qualified', 'products.qualification_expired']);
const NOT_BACK = 'products.not_back_yet';
/** What says the item was taken since the list was read: the list behind the dialog is stale. */
const TAKEN = new Set(['booking.conflict', 'booking.over_capacity', 'booking.overlap', 'products.out_of_service_then']);
/** What the engine says of a time that is taken, which units out of service then may make. */
const CONFLICT = new Set(['booking.conflict', 'booking.over_capacity']);
const OUT_THEN = 'products.out_of_service_then';
const MIDNIGHT = '00:00';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Its children's texts say Equipment's words and its times in Equipment's zone, never the person's or the browser's
 * (a refused booking's "already booked from 10:00", an issue of Find & book's list). The plugins' texts, when they
 * come or change, reach them without starting them anew: a dialog open then stays as it is.
 */
export function InEquipmentZone(props: { zone: string; children: ReactNode }) {
  const { language } = useI18n();
  return (
    <WordsProvider messages={equipmentWords(language)} timeZone={props.zone}>
      {props.children}
    </WordsProvider>
  );
}

/** `[start, end)` as Equipment shows it: "Mar 22, 2027, 10:00 – 11:00 AM", in `zone`. */
export function spanText(tag: string, zone: string, start: string, end: string): string {
  return dateFormat(tag, { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' }).formatRange(
    new Date(start),
    new Date(end),
  );
}

/**
 * The units of `item` that loans past their end and not back still hold, but for the booking `own`; Infinity when one
 * holds them all.
 */
function useNotBack(item: BookItem, own?: string): number {
  const { library } = useClients();
  const overdue = useApi(
    (signal) =>
      unwrap(
        library.GET('/v1/bookings', {
          params: { query: { resource_id: item.id, overdue: true, limit: 100 } },
          signal,
        }),
      ),
    [library, item.id],
  );
  let held = 0;
  for (const booking of overdue.data?.items ?? []) {
    if (booking.id === own) continue;
    const allocation = booking.resources.find((found) => found.resource_id === item.id);
    if (allocation) held += allocation.amount === null ? Number.POSITIVE_INFINITY : allocation.amount;
  }
  return held;
}

/** A day and its times, as `DayAndTimes` picks them: `to` 00:00 is the day's end. */
export interface DayTimes {
  day: string;
  from: string;
  to: string;
}

/** A start and an end, each a day and a time in Equipment's zone. */
export interface Times {
  startDay: string;
  startTime: string;
  endDay: string;
  endTime: string;
}

/** The instant of a day and a time in `zone`; null for an incomplete one (as Find & book reads its fields). */
function instantOrNull(day: string, time: string, zone: string): string | null {
  if (!DAY.test(day) || !TIME.test(time)) return null;
  try {
    return instantOf(day, time, zone);
  } catch {
    return null;
  }
}

/** `[start, end)` as the fields of a start and an end in `zone` hold it. */
export function timesOf(start: string, end: string, zone: string): Times {
  const [from, to] = [localOf(start, zone), localOf(end, zone)];
  return { startDay: from.day, startTime: from.time, endDay: to.day, endTime: to.time };
}

/** Whether `[start, end)` is within one day of `zone`, whose midnight may be its end. */
export function withinDay(start: string, end: string, zone: string): boolean {
  return timesOfDay(dayTimesOf(start, end, zone)).endDay === localOf(end, zone).day;
}

export function dayTimesOf(start: string, end: string, zone: string): DayTimes {
  const from = localOf(start, zone);
  return { day: from.day, from: from.time, to: localOf(end, zone).time };
}

/** The start and the end that a day and its times name. */
export function timesOfDay({ day, from, to }: DayTimes): Times {
  return { startDay: day, startTime: from, endDay: to === MIDNIGHT && DAY.test(day) ? nextDay(day) : day, endTime: to };
}

/** The instants `times` name in `zone`, and what is wrong with them (codes of the app's texts). */
export function spanOf(times: Times, zone: string, now: number) {
  const start = instantOrNull(times.startDay, times.startTime, zone);
  const end = instantOrNull(times.endDay, times.endTime, zone);
  const errors: { start?: string; end?: string } = {};
  if (start === null) errors.start = 'app.equipment.find.incomplete';
  else if (Date.parse(start) < now) errors.start = 'app.equipment.find.over';
  if (end === null) errors.end = 'app.equipment.find.incomplete';
  else if (start !== null && Date.parse(end) <= Date.parse(start)) errors.end = 'app.equipment.find.endBeforeStart';
  return { start, end, errors };
}

export type TimeErrors = ReturnType<typeof spanOf>['errors'];

/** What is wrong with the times, for the form: each at its field, `start` or `end`. */
export const wrongTimes = (errors: TimeErrors) =>
  (['start', 'end'] as const).flatMap((name) => {
    const code = errors[name];
    return code ? [{ path: [name], code }] : [];
  });

/** `times` with another start: the end follows it, keeping the length by the clock. */
export function startMoved(times: Times, next: { day: string; time: string }, zone: string): Times {
  const merged = { ...times, startDay: next.day, startTime: next.time };
  const { start, end } = spanOf(times, zone, 0);
  const moved = instantOrNull(next.day, next.time, zone);
  if (moved === null || start === null || end === null || Date.parse(end) <= Date.parse(start)) return merged;
  const byClock = movedAlong(
    { day: times.endDay, time: times.endTime },
    { day: times.startDay, time: times.startTime },
    next,
  );
  const until = instantOrNull(byClock.day, byClock.time, zone);
  // A start in the hour the clocks skip is the moment they start again, which the end by the clock may be too.
  const to =
    until !== null && Date.parse(until) <= Date.parse(moved)
      ? localOf(new Date(Date.parse(moved) + Date.parse(end) - Date.parse(start)).toISOString(), zone)
      : byClock;
  return { ...merged, endDay: to.day, endTime: to.time };
}

/** `times` with another start: the end keeps the length when that ends on the same day, or at its end. */
function fromMoved(times: DayTimes, from: string, zone: string): DayTimes {
  const moved = startMoved(timesOfDay(times), { day: times.day, time: from }, zone);
  const same = moved.endDay === times.day || (moved.endDay === nextDay(times.day) && moved.endTime === MIDNIGHT);
  return { ...times, from, ...(same ? { to: moved.endTime } : {}) };
}

/**
 * The most units of the item that `out` takes out of service at any one moment of `[start, end)`: outages one after
 * another don't add up, only those at the same time do.
 */
function unitsOut(out: readonly OutOfService[], start: string, end: string): number {
  const from = Date.parse(start);
  const to = Date.parse(end);
  // Each outage's start adds its units and its end takes them away; at the same instant an end comes first.
  const changes = out
    .filter((entry) => Date.parse(entry.start) < to && Date.parse(entry.end) > from)
    .flatMap((entry) => [
      { at: Math.max(Date.parse(entry.start), from), units: Number(entry.amount) },
      { at: Date.parse(entry.end), units: -Number(entry.amount) },
    ])
    .sort((one, other) => one.at - other.at || one.units - other.units);
  let now = 0;
  let most = 0;
  for (const change of changes) {
    now += change.units;
    most = Math.max(most, now);
  }
  return most;
}

/** `problem` with the engine's "already booked" said as "out of service then" (the plugin's own text). */
export function saidOutOfService(problem: Problem, name: string): Problem {
  const said = { code: OUT_THEN, params: { resource_name: name } };
  const errors = problem.errors ?? [];
  if (errors.length > 0) {
    const kept = errors.filter((error) => !CONFLICT.has(error.code));
    return kept.length === errors.length ? problem : { ...problem, errors: [...kept, { ...said, path: [] }] };
  }
  return CONFLICT.has(problem.code) ? { ...problem, ...said } : problem;
}

/** What the dialog sends, and checks as it changes: the item in its category, `amount` only when it has several. */
function bookingBody(
  category: EquipmentCategory,
  item: BookItem,
  span: { start: string; end: string },
  amount: number,
  note: string,
  forId: string | null,
): BookingIn {
  return {
    booking_type_id: category.bookingType,
    start: span.start,
    end: span.end,
    resources: [{ resource_id: item.id, ...(item.capacity > 1 ? { amount } : {}) }],
    ...(note.trim() ? { description: note.trim() } : {}),
    ...(forId ? { booked_for: forId } : {}),
  } as BookingIn;
}

/** How many the dialog starts with: `amount`, at least 1, at most what is free (`left`) or the item's capacity. */
function startingAmount(item: BookItem, amount: number, left: number | undefined): number {
  const most = left !== undefined && left >= 1 && left < item.capacity ? left : item.capacity;
  return Math.min(Math.max(1, amount), most);
}

/**
 * What the dialog's own dry run says before it opens (Describe it): null when it may open, else the problem as the
 * dialog would show it, "out of service then" rather than "already booked". Desk staff refused only for their own
 * missing qualification may open it: there they book for someone who has it. A problem the connection acted on (the
 * session ended) is thrown.
 */
export async function checkFirst(
  clients: { library: ApiClient; products: ProductsClient },
  data: EquipmentData,
  category: EquipmentCategory,
  booking: { item: BookItem; start: string; end: string; amount: number; note?: string },
): Promise<Problem | null> {
  const { item, start, end } = booking;
  const amount = startingAmount(item, booking.amount, undefined);
  const note = (booking.note ?? '').slice(0, MAX_NOTE);
  let problem: Problem;
  try {
    await unwrap(
      clients.library.POST('/v1/bookings', {
        params: { query: { dry_run: true } },
        body: bookingBody(category, item, { start, end }, amount, note, null),
      }),
    );
    return null;
  } catch (error) {
    const found = problemOf(error);
    if (found.handled) throw found;
    problem = found.problem;
  }
  const codes = problem.errors?.length ? problem.errors.map((one) => one.code) : [problem.code];
  if (data.can.forOthers && codes.every((code) => QUALIFICATION.has(code))) return null;
  const need = item.capacity > 1 ? amount : item.capacity;
  return outOfServiceSaid(clients.products, item, problem, { start, end }, need);
}

/**
 * `problem` with "already booked" said as "out of service then" when the units of `item` out of service in the span
 * (its page's read) leave fewer than `need`; as it is when it says no such thing, or the read fails.
 */
async function outOfServiceSaid(
  products: ProductsClient,
  item: BookItem,
  problem: Problem,
  span: { start: string; end: string },
  need: number,
): Promise<Problem> {
  const codes = [problem.code, ...(problem.errors ?? []).map((one) => one.code)];
  if (!codes.some((code) => CONFLICT.has(code))) return problem;
  try {
    const read = await unwrap(
      products.GET('/v1/plugins/products/equipment/items/{resource_id}', {
        params: { path: { resource_id: item.id } },
      }),
    );
    return item.capacity - unitsOut(read.out_of_service, span.start, span.end) < need
      ? saidOutOfService(problem, item.name)
      : problem;
  } catch {
    return problem; // read and failed: the engine's sentence stays, as in the dialog
  }
}

/** What of the item is out of service now or later, read once the dry run says its time is taken; null until then. */
function useOutOfService(id: string, taken: boolean): { out: OutOfService[] | null; reading: boolean } {
  const { products } = useClients();
  const read = useApi(
    async (signal) =>
      taken
        ? (
            await unwrap(
              products.GET('/v1/plugins/products/equipment/items/{resource_id}', {
                params: { path: { resource_id: id } },
                signal,
              }),
            )
          ).out_of_service
        : null,
    [products, id, taken],
  );
  const out = taken && !read.loading ? (read.data ?? null) : null;
  // Read and failed: the engine's sentence stays.
  return { out, reading: taken && out === null && read.problem === null };
}

/** What a form shows when `problem` is known without asking the server. */
export const refusedBy = (problem: Problem): Check => ({ answer: null, problem, checking: false });

/** What the server's dry run says of `item` as a form changes, in Equipment's words. */
export interface ItemCheck {
  /** With "already booked" said as "out of service then" where that is why. */
  check: Check;
  /** The codes of what it refuses. */
  refusals: readonly string[];
  requested: boolean;
  /** An earlier loan isn't back, so that what is asked for can't fit. */
  notBack: boolean;
  /** `error`, a refusal as it is sent, as the dialog says it; the page's list is told that it's stale. */
  refused(error: ApiProblem, span: { start: string; end: string }): Promise<ApiProblem>;
}

/** `ask.body`: what to check, null for nothing; `of`: the booking it changes; `need`: how many units it asks for. */
export function useItemCheck(
  item: BookItem,
  ask: { body: BookingIn | BookingPatch | null; of?: string; start: string | null; end: string | null; need: number },
  onRefused: () => void,
): ItemCheck {
  const { products } = useClients();
  const { start, end, need } = ask;
  const check = useCheck(ask.body, ask.of);
  const refusals = check.problem ? [check.problem.code, ...(check.problem.errors ?? []).map((one) => one.code)] : [];
  const held = useNotBack(item, ask.of);
  // Taken then: is it out of service, so many units that what is asked for can't fit?
  const conflict = refusals.some((code) => CONFLICT.has(code));
  const outages = useOutOfService(item.id, conflict);
  const outThen =
    outages.out !== null && start !== null && end !== null && item.capacity - unitsOut(outages.out, start, end) < need;
  // Someone else was quicker before it was sent: the dry run shows it, and the list behind is read again, once.
  const taken = refusals.some((code) => TAKEN.has(code));
  const told = useRef(false);
  useEffect(() => {
    if (taken && !told.current) {
      told.current = true;
      onRefused();
    }
  }, [taken, onRefused]);
  return {
    check: {
      ...check,
      checking: check.checking || outages.reading,
      problem: outages.reading
        ? null
        : check.problem && outThen
          ? saidOutOfService(check.problem, item.name)
          : check.problem,
    },
    refusals,
    requested: check.answer?.status === 'requested',
    notBack: held > 0 && item.capacity - held < need,
    async refused(error, span) {
      onRefused();
      if (outThen) return new ApiProblem(saidOutOfService(error.problem, item.name));
      // Taken out of service since the check, which then read nothing of it: read it now.
      return new ApiProblem(await outOfServiceSaid(products, item, error.problem, span, need));
    },
  };
}

/** A series that was made: its id, how many times it has, and the days of those left out, when there are any. */
export interface SeriesMade {
  id: string;
  times: number;
  left?: string;
}

export function BookDialog(props: {
  data: EquipmentData;
  item: BookItem;
  look?: ItemLook;
  start: string;
  end: string;
  amount: number;
  /** How many of it are free then, when the page knows (Find & book's list): the most "How many" asks for. */
  left?: number;
  /** The days and times are picked in the dialog (Rooms' "Book", a month's drawing): `start` and `end` come first. */
  editTimes?: boolean;
  /** The note it starts with (Describe it's description). */
  note?: string;
  /** A line above the form: what of a description was left out (Describe it). */
  intro?: string;
  /** `series`: when it repeats; `booking` is then its first. */
  onBooked(booking: Booking, series?: SeriesMade): void;
  onRefused(): void;
  onClose(): void;
}) {
  return (
    <InEquipmentZone zone={props.data.zone}>
      <BookForm {...props} />
    </InEquipmentZone>
  );
}

function BookForm(props: Parameters<typeof BookDialog>[0]) {
  const { t, tag } = useI18n();
  const { library } = useClients();
  const { data, item } = props;
  const category = data.categories.find((found) => found.id === item.category);
  const several = item.capacity > 1;
  const left = props.left;
  const most = left !== undefined && left >= 1 && left < item.capacity ? left : item.capacity;
  const known = most < item.capacity;
  const [amountText, setAmountText] = useState(() => String(startingAmount(item, props.amount, left)));
  const [person, setPerson] = useState<PersonOut | null>(null);
  const [note, setNote] = useState(() => (props.note ?? '').slice(0, MAX_NOTE));
  const amount = Number(amountText);
  const amountOk = !several || (Number.isInteger(amount) && amount >= 1);
  const [times, setTimes] = useState(() => timesOf(props.start, props.end, data.zone));
  // Within one day, it has a day and two times; over several, a first and a last day.
  const [oneDay] = useState(() => withinDay(props.start, props.end, data.zone));
  const picked = props.editTimes ? spanOf(times, data.zone, Date.now()) : null;
  const start = picked ? picked.start : props.start;
  const end = picked ? picked.end : props.end;
  const timesOk = start !== null && end !== null && !picked?.errors.start && !picked?.errors.end;

  const need = several ? amount : item.capacity;

  const [chosen, setChosen] = useState<RepeatChoice>('none');
  const [lastDay, setLastDay] = useState<string | null>(null);
  // While a time is half typed, "Repeat" stays as it was for the last whole one.
  const whole = useRef({ start: props.start, end: props.end });
  if (start !== null && end !== null && timesOk) whole.current = { start, end };
  const endsOf = (one: RepeatChoice) =>
    category && repeatEnds(one, whole.current, { category, item, zone: data.zone, now: Date.now() });
  const choices = CHOICES.filter(endsOf);
  const choice = choices.includes(chosen) ? chosen : 'none';
  const ends = endsOf(choice);
  const repeats = ends && choice !== 'none';
  const until = lastDay ?? ends?.first ?? '';
  // The first of the times, where that isn't the one picked.
  const firstSpan = firstTime(choice, whole.current, data.zone);
  const { rule, wrong: untilWrong } = repeatRule(choice, firstSpan.start, until, data.zone);

  const body =
    category && amountOk && timesOk ? bookingBody(category, item, firstSpan, amount, note, person?.id ?? null) : null;
  // Past the item's last day nothing is asked of the server, which would book it (not-offered.ts).
  const over = body && pastLastDay(item, repeats ? until : lastDayOf(firstSpan.end, data.zone), tag);
  const said = useRef<HTMLDivElement>(null);
  const [round, setRound] = useState(0);
  const asked = over ? null : body && withoutNote(body);
  const seriesBody = body && repeats && rule !== null && !untilWrong ? { ...body, rule } : null;
  const series = useSeriesCheck(
    seriesBody && !over ? { ...withoutNote(seriesBody), on_conflict: 'skip' } : null,
    round,
  );

  const single = useItemCheck(item, { body: repeats ? null : asked, start, end, need }, props.onRefused);
  const refusals = repeats ? refusedCodes(series.problem) : single.refusals;
  const requested = repeats
    ? (series.answer?.bookings.some((made) => made.status === 'requested') ?? false)
    : single.requested;
  // How many can be booked although others can't: the button's offer.
  const others =
    !series.checking && series.answer && series.answer.skipped.length > 0 ? series.answer.bookings.length : 0;
  // Desk staff refused for their own missing qualification book for someone who has it, where they may.
  const forNeeded = data.can.forOthers && person === null && refusals.some((code) => QUALIFICATION.has(code));

  async function submitSeries() {
    if (untilWrong) throw formProblem([{ path: ['until'], code: untilWrong }]);
    if (!seriesBody) return false;
    let made: SeriesWrite;
    try {
      made = await unwrap(
        library.POST('/v1/series', { body: { ...seriesBody, on_conflict: others > 0 ? 'skip' : 'fail' } }),
      );
    } catch (error) {
      if (!(error instanceof ApiProblem)) throw error;
      const { problem } = error;
      if (problem.status === 409) {
        props.onRefused();
        setRound((count) => count + 1);
      }
      // What is wrong with the rule is "Until": the form's other choices can't be.
      const errors = problem.errors?.map((one) => (one.path.at(-1) === 'rule' ? { ...one, path: ['until'] } : one));
      throw new ApiProblem(errors ? { ...problem, errors } : problem, error.handled);
    }
    const [first] = made.bookings;
    const left = made.skipped.length > 0 ? { left: shownDays(made.skipped, { t, tag, zone: data.zone }) } : {};
    if (!first) return false;
    props.onBooked(first, { id: made.id, times: made.bookings.length, ...left });
    return true;
  }

  async function submit() {
    const wrong = picked ? wrongTimes(picked.errors) : [];
    if (wrong.length > 0) throw formProblem(wrong);
    if (forNeeded) throw formProblem([{ path: ['booked_for'], code: 'app.equipment.book.chooseFor' }]);
    if (!body) throw formProblem([{ path: ['amount'], code: 'app.equipment.book.amountNeeded' }]);
    if (over) {
      // It says why already: the reader is led there, instead of hearing it twice.
      said.current?.focus();
      return false;
    }
    if (repeats) return submitSeries();
    let made: Booking;
    try {
      made = await unwrap(library.POST('/v1/bookings', { body }));
    } catch (error) {
      if (!(error instanceof ApiProblem) || error.problem.status !== 409) throw error;
      throw await single.refused(error, body);
    }
    props.onBooked(made);
    return true;
  }

  const submitText =
    others > 0
      ? t(requested ? 'app.equipment.repeat.requestOthers' : 'app.equipment.repeat.bookOthers', { count: others })
      : t(requested ? 'app.equipment.book.request' : 'app.equipment.book.submit');
  return (
    <FormDialog
      title={t('app.equipment.book.title', { name: item.name })}
      submit={submitText}
      onClose={props.onClose}
      onSubmit={submit}
      instead={
        !category && (
          <Box sx={{ display: 'grid', gap: 2, justifyItems: 'start' }}>
            <Typography>{t('app.equipment.book.noCategory')}</Typography>
            <Button onClick={props.onClose}>{t('app.cancel')}</Button>
          </Box>
        )
      }
    >
      {category && (
        <>
          {props.intro && <Notice kind="info">{props.intro}</Notice>}
          <What
            data={data}
            item={item}
            category={category}
            look={props.look}
            when={picked ? null : spanText(tag, data.zone, firstSpan.start, firstSpan.end)}
          />
          {picked && oneDay && (
            <DayAndTimes
              zone={data.zone}
              step={category.minuteStep}
              times={{ day: times.startDay, from: times.startTime, to: times.endTime }}
              errors={picked.errors}
              onChange={(next) => setTimes(timesOfDay(next))}
            />
          )}
          {picked && !oneDay && (
            <StartAndEnd
              zone={data.zone}
              step={category.minuteStep}
              times={times}
              errors={picked.errors}
              onChange={setTimes}
            />
          )}
          {ends && (
            <RepeatFields
              choices={choices}
              choice={choice}
              onChoice={setChosen}
              until={until}
              last={ends.last}
              picked={localOf(whole.current.start, data.zone).day}
              from={localOf(firstSpan.start, data.zone).day}
              error={untilWrong}
              onUntil={setLastDay}
            />
          )}
          {several && (
            <CountField
              name="amount"
              label={t('app.equipment.book.amount')}
              hint={
                known
                  ? t('app.equipment.find.someFree', { left: most, capacity: item.capacity })
                  : t('app.equipment.book.amountHint', { capacity: item.capacity })
              }
              max={most}
              value={amountText}
              onChange={setAmountText}
            />
          )}
          {data.can.forOthers && (
            <PersonSearch
              name="booked_for"
              label={t('app.equipment.book.for')}
              hint={t(forNeeded ? 'app.equipment.book.forNeeded' : 'app.equipment.book.forHint')}
              placeholder={t('app.equipment.book.forYou')}
              clear={t('app.equipment.book.forYourself')}
              value={person}
              onPick={setPerson}
            />
          )}
          <TextAreaField
            name="description"
            label={t('app.equipment.book.note')}
            rows={2}
            maxLength={MAX_NOTE}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
          {repeats && !over ? (
            <SeriesLines check={series} notBack={single.notBack} name={item.name} />
          ) : (
            <CheckLines
              ref={said}
              check={over ? refusedBy(over) : single.check}
              requested={requested}
              notBack={single.notBack}
              name={item.name}
            />
          )}
        </>
      )}
    </FormDialog>
  );
}

/** One day and its times in `zone`, in a row; on a phone the day has a line of its own. A new start keeps the length. */
export function DayAndTimes(props: {
  zone: string;
  /** In minutes. */
  step: number;
  times: DayTimes;
  errors: TimeErrors;
  onChange(times: DayTimes): void;
}) {
  const { t } = useI18n();
  const { times, errors, onChange } = props;
  return (
    <Box
      role="group"
      aria-label={t('app.equipment.book.when')}
      sx={{
        display: 'grid',
        alignItems: 'start',
        gap: 1.5,
        gridTemplateColumns: {
          xs: 'repeat(2, minmax(0, 1fr))',
          sm: 'minmax(0, 1.4fr) repeat(2, minmax(0, 1fr))',
        },
        '& > :first-of-type': { gridColumn: { xs: '1 / -1', sm: 'auto' } },
      }}
    >
      <DayField
        name="day"
        label={t('app.equipment.book.day')}
        required
        value={times.day}
        onChange={(day) => onChange({ ...times, day })}
      />
      <TimeField
        name="start"
        label={t('app.equipment.book.from')}
        required
        step={props.step}
        value={times.from}
        error={errors.start && t(errors.start)}
        onChange={(from) => onChange(fromMoved(times, from, props.zone))}
      />
      <TimeField
        name="end"
        label={t('app.equipment.book.to')}
        required
        step={props.step}
        value={times.to}
        error={errors.end && t(errors.end)}
        onChange={(to) => onChange({ ...times, to })}
      />
    </Box>
  );
}

/** A start and an end in `zone`, each a day and a time, for a booking over several days. A new start keeps the length. */
export function StartAndEnd(props: {
  zone: string;
  /** In minutes. */
  step: number;
  times: Times;
  errors: TimeErrors;
  /** The start stays: a loan that is out has begun. */
  endOnly?: boolean;
  onChange(times: Times): void;
}) {
  const { t } = useI18n();
  const { step, times, errors, onChange } = props;
  return (
    <FieldGroup name="when" legend={t('app.equipment.book.when')}>
      <Box sx={{ display: 'grid', gap: 2 }}>
        {!props.endOnly && (
          <DayAndTime
            name="start"
            dayLabel={t('app.equipment.find.startDay')}
            timeLabel={t('app.equipment.find.startTime')}
            day={times.startDay}
            time={times.startTime}
            step={step}
            error={errors.start && t(errors.start)}
            required
            onChange={(next) => onChange(startMoved(times, next, props.zone))}
          />
        )}
        <DayAndTime
          name="end"
          dayLabel={t('app.equipment.find.endDay')}
          timeLabel={t('app.equipment.find.endTime')}
          day={times.endDay}
          time={times.endTime}
          step={step}
          error={errors.end && t(errors.end)}
          required
          onChange={(next) => onChange({ ...times, endDay: next.day, endTime: next.time })}
        />
      </Box>
    </FieldGroup>
  );
}

/** The item at a glance: its picture, category and place, and, unless it's picked in the form, when. */
export function What(props: {
  data: EquipmentData;
  item: BookItem;
  category: EquipmentCategory;
  look?: ItemLook | undefined;
  /** Its name, where the dialog's title doesn't say it. */
  name?: string;
  when: string | null;
}) {
  const { t } = useI18n();
  const { data, item, category, look } = props;
  return (
    <Card sx={{ display: 'flex', bgcolor: 'background.hover' }}>
      <Box sx={{ flex: 'none', position: 'relative', width: { xs: 88, sm: 128 }, '& > *': { position: 'absolute' } }}>
        <ItemPicture
          file={look?.image ?? null}
          name={item.name}
          category={category}
          tone={toneOf(data.allCategories, category.id)}
          iconSize={36}
        />
      </Box>
      <Box sx={{ display: 'grid', alignContent: 'center', gap: 0.5, minWidth: 0, minHeight: 76, px: 1.5, py: 1.25 }}>
        {props.name && (
          <Typography variant="subtitle1" component="p" sx={{ overflowWrap: 'anywhere' }}>
            {props.name}
          </Typography>
        )}
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {category.name}
        </Typography>
        <PlaceLine path={look?.path ?? []} />
        {props.when && (
          <Typography variant="body2" sx={{ display: 'flex', gap: 0.5, fontWeight: 600 }}>
            <CalendarMonthOutlined
              titleAccess={t('app.equipment.book.when')}
              sx={{ flex: 'none', fontSize: 16, mt: '2px' }}
            />
            <span>{props.when}</span>
          </Typography>
        )}
      </Box>
    </Card>
  );
}

/**
 * What the check says, in one box with the colour of the gravest: that it needs approval, the warnings, an earlier loan
 * not back, or why it would be refused; that it's free when there is none of it. "Checking…" until the first answer:
 * checked again, what it said stays, marked busy, so the buttons under it don't move with each pause in typing; but not
 * that it's free: of another time or amount nothing is known yet. A note alone isn't checked (`withoutNote`): where the
 * form opens with nothing to check, `hint` keeps the room of the answer, so its first one moves nothing either.
 */
export function CheckLines(props: {
  /** What says it, for the focus: why the button did nothing. */
  ref?: Ref<HTMLDivElement>;
  check: Check;
  requested: boolean;
  /** What it says when it needs approval. */
  approval?: string;
  notBack: boolean;
  name: string;
  hint?: string;
}) {
  const { t, translator } = useI18n();
  const { answer, problem, checking } = props.check;
  const lines: Line[] = [];
  if (answer && props.requested) lines.push({ text: props.approval ?? t('app.equipment.book.approval'), kind: 'info' });
  for (const warning of answer?.warnings ?? []) lines.push({ text: t(warning.code, warning.params), kind: 'warning' });
  if (props.notBack) lines.push({ text: t(NOT_BACK, { resource_name: props.name }), kind: 'warning' });
  if (problem) {
    for (const text of translator.formatProblem(problem).split('\n')) lines.push({ text, kind: 'error' });
  }
  const free = answer !== null && lines.length === 0 && !checking ? t('app.equipment.book.free') : null;
  if (checking && problem === null && lines.length === 0) {
    lines.push({ text: t('app.equipment.book.checking'), kind: 'info' });
  }
  return <Lines ref={props.ref} checking={checking} free={free} lines={lines} hint={props.hint} />;
}

/** The same of a booking that repeats. What it says of other times is wrong at once, so "Checking…" takes its place. */
function SeriesLines(props: { check: DryRun<SeriesWrite>; notBack: boolean; name: string }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { checking } = props.check;
  const said = seriesLines(props.check, i18n);
  const lines = checking ? [] : said.lines;
  if (props.notBack) lines.push({ text: t(NOT_BACK, { resource_name: props.name }), kind: 'warning' });
  if (checking) lines.push({ text: t('app.equipment.book.checking'), kind: 'info' });
  return <Lines checking={checking} free={lines.length === 0 ? said.free : null} lines={lines} />;
}

/** `free`: that it's free, when there is nothing else to say; `hint`: what stands there while there is nothing at all. */
function Lines(props: {
  ref?: Ref<HTMLDivElement> | undefined;
  checking: boolean;
  free: string | null;
  lines: readonly Line[];
  hint?: string | undefined;
}) {
  const { checking, free, lines } = props;
  const kind = (['error', 'warning'] as const).find((one) => lines.some((line) => line.kind === one)) ?? 'info';
  return (
    // There from the start, for who listens; empty it's out of the form's grid: no track, so no gap around it.
    <Box
      ref={props.ref}
      role="status"
      tabIndex={-1}
      aria-busy={checking || undefined}
      sx={{ '&:empty': { position: 'absolute' } }}
    >
      {(free || lines.length > 0) && (
        // MUI's Alert is an alert whatever it says: the status around it is what is read out.
        <Alert role="none" severity={free ? 'success' : kind} sx={{ opacity: checking ? 0.75 : 1 }}>
          {free}
          {lines.map((line) => (
            <div key={line.text}>{line.text}</div>
          ))}
        </Alert>
      )}
      {!free && lines.length === 0 && props.hint && (
        <Alert role="none" severity="info" icon={false} sx={{ bgcolor: 'action.hover', color: 'text.secondary' }}>
          {props.hint}
        </Alert>
      )}
    </Box>
  );
}
