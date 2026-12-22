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
 * engine's "already booked". With `editTimes` (Rooms' "Book", the phone's way) the day and the times are picked in it,
 * in Equipment's zone at the category's step; the dry run runs again as they change.
 *
 * "Describe it" on Find & book (§10) opens it only once `checkFirst`, the same dry run, allows it, with the
 * description as its note and a line of what of the description was left out (`intro`).
 */
import { type ApiClient, type Booking, dateFormat, type Problem } from '@open-scheduler/core';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { PersonPicker } from '../../admin/person-picker';
import { formProblem } from '../../admin/refusal';
import { nextDay } from '../../admin/zoned';
import type { ProductsClient } from '../../api/clients';
import { ApiProblem, problemOf, unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import type { PersonOut } from '../../api/types';
import { useApi } from '../../api/use-api';
import { useI18n, WordsProvider } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { Dialog } from '../../ui/dialog';
import { Field, FieldGroup, TextAreaField } from '../../ui/field';
import { Form, useFormState } from '../../ui/form';
import { type BookingIn, type Check, useCheck } from '../leave/use-check';
import { instantOf, localOf } from '../times';
import type { EquipmentCategory, EquipmentData } from './data';
import { equipmentWords } from './words';

type OutOfService = components['schemas']['OutOfServiceOut'];

export interface BookItem {
  id: string;
  name: string;
  /** Its category's id (its resource type). */
  category: string;
  capacity: number;
}

const MAX_NOTE = 2000;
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

/** The units of `item` that loans past their end and not back still hold; Infinity when one holds them all. */
function useNotBack(item: BookItem): number {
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
    const allocation = booking.resources.find((found) => found.resource_id === item.id);
    if (allocation) held += allocation.amount === null ? Number.POSITIVE_INFINITY : allocation.amount;
  }
  return held;
}

/** A day and its times, as `editTimes` picks them: `to` 00:00 is the day's end. */
interface DayTimes {
  day: string;
  from: string;
  to: string;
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

function dayTimesOf(start: string, end: string, zone: string): DayTimes {
  const from = localOf(start, zone);
  return { day: from.day, from: from.time, to: localOf(end, zone).time };
}

/** The instants `times` name in `zone`, and what is wrong with them (codes of the app's texts). */
function spanOf(times: DayTimes, zone: string, now: number) {
  const start = instantOrNull(times.day, times.from, zone);
  const endDay = times.to === MIDNIGHT && DAY.test(times.day) ? nextDay(times.day) : times.day;
  const end = instantOrNull(endDay, times.to, zone);
  const errors: { start?: string; end?: string } = {};
  if (start === null) errors.start = 'app.equipment.find.incomplete';
  else if (Date.parse(start) < now) errors.start = 'app.equipment.find.over';
  if (end === null) errors.end = 'app.equipment.find.incomplete';
  else if (start !== null && Date.parse(end) <= Date.parse(start)) errors.end = 'app.equipment.find.endBeforeStart';
  return { start, end, errors };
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
function saidOutOfService(problem: Problem, name: string): Problem {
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
  if (data.can.desk && codes.every((code) => QUALIFICATION.has(code))) return null;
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

export function BookDialog(props: {
  data: EquipmentData;
  item: BookItem;
  start: string;
  end: string;
  amount: number;
  /** How many of it are free then, when the page knows (Find & book's list): the most "How many" asks for. */
  left?: number;
  /** The day and the times are picked in the dialog (Rooms' "Book"): `start` and `end` are where they start. */
  editTimes?: boolean;
  /** The note it starts with (Describe it's description). */
  note?: string;
  /** A line above the form: what of a description was left out (Describe it). */
  intro?: string;
  onBooked(booking: Booking): void;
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
  const { library, products } = useClients();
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
  const [times, setTimes] = useState(() => dayTimesOf(props.start, props.end, data.zone));
  const picked = props.editTimes ? spanOf(times, data.zone, Date.now()) : null;
  const start = picked ? picked.start : props.start;
  const end = picked ? picked.end : props.end;
  const timesOk = start !== null && end !== null && !picked?.errors.start && !picked?.errors.end;

  const body =
    category && amountOk && start !== null && end !== null && timesOk
      ? bookingBody(category, item, { start, end }, amount, note, person?.id ?? null)
      : null;
  const check = useCheck(body);
  const refusals = check.problem ? [check.problem.code, ...(check.problem.errors ?? []).map((one) => one.code)] : [];
  // Desk staff refused for their own missing qualification book for someone who has it.
  const forNeeded = data.can.desk && person === null && refusals.some((code) => QUALIFICATION.has(code));
  const held = useNotBack(item);
  const notBack = held > 0 && item.capacity - held < (several ? amount : item.capacity);
  const requested = check.answer?.status === 'requested';
  // Taken then: is it out of service, so many units that what is asked for can't fit?
  const conflict = refusals.some((code) => CONFLICT.has(code));
  const outages = useOutOfService(item.id, conflict);
  const need = several ? amount : item.capacity;
  const outThen =
    outages.out !== null && start !== null && end !== null && item.capacity - unitsOut(outages.out, start, end) < need;
  const shown: Check = {
    ...check,
    checking: check.checking || outages.reading,
    problem: outages.reading
      ? null
      : check.problem && outThen
        ? saidOutOfService(check.problem, item.name)
        : check.problem,
  };
  // Someone else was quicker before it was sent: the dry run shows it, and the list behind is read again, once.
  const taken = refusals.some((code) => TAKEN.has(code));
  const told = useRef(false);
  const { onRefused } = props;
  useEffect(() => {
    if (taken && !told.current) {
      told.current = true;
      onRefused();
    }
  }, [taken, onRefused]);

  async function submit() {
    const wrong = picked
      ? (['start', 'end'] as const).flatMap((name) => {
          const code = picked.errors[name];
          return code ? [{ path: [name], code }] : [];
        })
      : [];
    if (wrong.length > 0) throw formProblem(wrong);
    if (forNeeded) throw formProblem([{ path: ['booked_for'], code: 'app.equipment.book.chooseFor' }]);
    if (!body) throw formProblem([{ path: ['amount'], code: 'app.equipment.book.amountNeeded' }]);
    let made: Booking;
    try {
      made = await unwrap(library.POST('/v1/bookings', { body }));
    } catch (error) {
      if (!(error instanceof ApiProblem) || error.problem.status !== 409) throw error;
      props.onRefused();
      if (outThen) throw new ApiProblem(saidOutOfService(error.problem, item.name));
      // Taken out of service since the check, which then read nothing of it: read it now.
      throw new ApiProblem(await outOfServiceSaid(products, item, error.problem, body, need));
    }
    props.onBooked(made);
  }

  /** A new start keeps the length when the end it gives is on the same day (or at its end). */
  const moveFrom = (from: string) => {
    const next = { ...times, from };
    const moved = instantOrNull(times.day, from, data.zone);
    if (picked?.start && picked.end && moved !== null && Date.parse(picked.end) > Date.parse(picked.start)) {
      const to = localOf(
        new Date(Date.parse(moved) + Date.parse(picked.end) - Date.parse(picked.start)).toISOString(),
        data.zone,
      );
      if (to.day === times.day) next.to = to.time;
      else if (to.day === nextDay(times.day) && to.time === MIDNIGHT) next.to = MIDNIGHT;
    }
    setTimes(next);
  };

  const cancel = (
    <button type="button" className="button" onClick={props.onClose}>
      {t('app.cancel')}
    </button>
  );
  return (
    <Dialog
      title={t('app.equipment.book.title', { name: item.name })}
      onClose={props.onClose}
      className="equipment-book"
    >
      {!category ? (
        <>
          <p>{t('app.equipment.book.noCategory')}</p>
          {cancel}
        </>
      ) : (
        <Form
          onSubmit={submit}
          submit={requested ? t('app.equipment.book.request') : t('app.equipment.book.submit')}
          actions={cancel}
        >
          {props.intro && <p className="equipment-book-intro">{props.intro}</p>}
          <dl className="described equipment-book-what">
            <div>
              <dt>{t('app.equipment.book.category')}</dt>
              <dd>{category.name}</dd>
            </div>
            {!picked && (
              <div>
                <dt>{t('app.equipment.book.when')}</dt>
                <dd>{spanText(tag, data.zone, props.start, props.end)}</dd>
              </div>
            )}
          </dl>
          {picked && (
            <fieldset className="field-group equipment-book-times">
              <legend>{t('app.equipment.book.when')}</legend>
              <div className="equipment-book-day-times">
                <TimeField
                  name="day"
                  type="date"
                  label={t('app.equipment.book.day')}
                  value={times.day}
                  onChange={(day) => setTimes({ ...times, day })}
                />
                <TimeField
                  name="start"
                  type="time"
                  label={t('app.equipment.book.from')}
                  step={category.minuteStep}
                  value={times.from}
                  error={picked.errors.start && t(picked.errors.start)}
                  onChange={moveFrom}
                />
                <TimeField
                  name="end"
                  type="time"
                  label={t('app.equipment.book.to')}
                  step={category.minuteStep}
                  value={times.to}
                  error={picked.errors.end && t(picked.errors.end)}
                  onChange={(to) => setTimes({ ...times, to })}
                />
              </div>
            </fieldset>
          )}
          {several && (
            <Field
              name="amount"
              type="number"
              inputMode="numeric"
              min={1}
              max={most}
              step={1}
              label={t('app.equipment.book.amount')}
              hint={
                known
                  ? t('app.equipment.find.someFree', { left: most, capacity: item.capacity })
                  : t('app.equipment.book.amountHint', { capacity: item.capacity })
              }
              value={amountText}
              onChange={(event) => setAmountText(event.target.value)}
            />
          )}
          {data.can.desk && (
            <FieldGroup
              name="booked_for"
              legend={t('app.equipment.book.for')}
              hint={t(forNeeded ? 'app.equipment.book.forNeeded' : 'app.equipment.book.forHint')}
            >
              <p className="equipment-book-for">
                {person
                  ? t('app.equipment.book.forPerson', { name: person.display_name })
                  : t('app.equipment.book.forYou')}
                {person && (
                  <>
                    {' '}
                    <button type="button" className="link-button" onClick={() => setPerson(null)}>
                      {t('app.equipment.book.forYourself')}
                    </button>
                  </>
                )}
              </p>
              <PersonPicker label={t('app.equipment.book.findPerson')} onPick={setPerson} />
            </FieldGroup>
          )}
          <TextAreaField
            name="description"
            label={t('app.equipment.book.note')}
            rows={2}
            maxLength={MAX_NOTE}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
          <CheckLines check={shown} requested={requested} notBack={notBack} name={item.name} />
        </Form>
      )}
    </Dialog>
  );
}

/** A day or a time picked in the dialog, in Equipment's zone; `error` the page's own text, else the form's. */
function TimeField(props: {
  name: string;
  type: 'date' | 'time';
  label: string;
  value: string;
  /** In minutes. */
  step?: number;
  error?: string | undefined;
  onChange(value: string): void;
}) {
  const { errors } = useFormState();
  const id = useId();
  const error = props.error || errors[props.name];
  return (
    <div className="field">
      <label htmlFor={id}>{props.label}</label>
      <input
        id={id}
        name={props.name}
        type={props.type}
        value={props.value}
        step={props.step === undefined ? undefined : props.step * 60}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => props.onChange(event.target.value)}
      />
      {error && (
        <p id={`${id}-error`} className="field-error">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * What the check says: that it needs approval, the warnings, an earlier loan not back, or why it would be refused.
 * "Checking…" only until the first answer: checked again (the note typed), what it said stays, marked busy, and when
 * that was nothing, nothing shows, so the buttons under it don't move with each pause in typing.
 */
function CheckLines(props: { check: Check; requested: boolean; notBack: boolean; name: string }) {
  const { t, translator } = useI18n();
  const { answer, problem, checking } = props.check;
  const lines: { text: string; tone: 'info' | 'warning' | 'error' }[] = [];
  if (answer && props.requested) lines.push({ text: t('app.equipment.book.approval'), tone: 'info' });
  for (const warning of answer?.warnings ?? []) lines.push({ text: t(warning.code, warning.params), tone: 'warning' });
  if (props.notBack) lines.push({ text: t(NOT_BACK, { resource_name: props.name }), tone: 'warning' });
  if (problem) {
    for (const text of translator.formatProblem(problem).split('\n')) lines.push({ text, tone: 'error' });
  }
  const first = answer === null && problem === null;
  return (
    <div className="equipment-check" role="status" aria-busy={checking || undefined}>
      {checking && first && lines.length === 0 && (
        <p className="equipment-check-line field-hint">{t('app.equipment.book.checking')}</p>
      )}
      {lines.map((line) => (
        <p key={line.text} className={`equipment-check-line equipment-check-${line.tone}`}>
          {line.text}
        </p>
      ))}
    </div>
  );
}
