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
 */
import { type Booking, dateFormat, type Messages } from '@open-scheduler/core';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { PersonPicker } from '../../admin/person-picker';
import { formProblem } from '../../admin/refusal';
import { ApiProblem, unwrap } from '../../api/problems';
import type { PersonOut } from '../../api/types';
import { useApi } from '../../api/use-api';
import { I18nProvider, useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { Dialog } from '../../ui/dialog';
import { Field, FieldGroup, TextAreaField } from '../../ui/field';
import { Form } from '../../ui/form';
import { type BookingIn, type Check, useCheck } from '../leave/use-check';
import type { EquipmentData } from './data';
import { equipmentWords } from './words';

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

const ids = new WeakMap<readonly Messages[], number>();
let counted = 0;
/** One number per layers array: a new array (the plugins' texts read again) starts the provider below anew. */
function idOf(layers: readonly Messages[]): number {
  let found = ids.get(layers);
  if (found === undefined) {
    counted += 1;
    found = counted;
    ids.set(layers, found);
  }
  return found;
}

/**
 * Its children's texts say Equipment's words and its times in Equipment's zone, never the person's or the browser's
 * (a refused booking's "already booked from 10:00", an issue of Find & book's list).
 */
export function InEquipmentZone(props: { zone: string; children: ReactNode }) {
  const { tag, language, layers } = useI18n();
  const zoned = useMemo(() => [...layers, equipmentWords(language)], [layers, language]);
  return (
    <I18nProvider key={idOf(layers)} tag={tag} timeZone={props.zone} layers={zoned}>
      {props.children}
    </I18nProvider>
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

export function BookDialog(props: {
  data: EquipmentData;
  item: BookItem;
  start: string;
  end: string;
  amount: number;
  /** How many of it are free then, when the page knows (Find & book's list): the most "How many" asks for. */
  left?: number;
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
  const { library } = useClients();
  const { data, item } = props;
  const category = data.categories.find((found) => found.id === item.category);
  const several = item.capacity > 1;
  const left = props.left;
  const most = left !== undefined && left >= 1 && left < item.capacity ? left : item.capacity;
  const known = most < item.capacity;
  const [amountText, setAmountText] = useState(String(Math.min(Math.max(1, props.amount), most)));
  const [person, setPerson] = useState<PersonOut | null>(null);
  const [note, setNote] = useState('');
  const amount = Number(amountText);
  const amountOk = !several || (Number.isInteger(amount) && amount >= 1);

  const body: BookingIn | null =
    category && amountOk
      ? ({
          booking_type_id: category.bookingType,
          start: props.start,
          end: props.end,
          resources: [{ resource_id: item.id, ...(several ? { amount } : {}) }],
          ...(note.trim() ? { description: note.trim() } : {}),
          ...(person ? { booked_for: person.id } : {}),
        } as BookingIn)
      : null;
  const check = useCheck(body);
  const refusals = check.problem ? [check.problem.code, ...(check.problem.errors ?? []).map((one) => one.code)] : [];
  // Desk staff refused for their own missing qualification book for someone who has it.
  const forNeeded = data.can.desk && person === null && refusals.some((code) => QUALIFICATION.has(code));
  const held = useNotBack(item);
  const notBack = held > 0 && item.capacity - held < (several ? amount : item.capacity);
  const requested = check.answer?.status === 'requested';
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
    if (forNeeded) throw formProblem([{ path: ['booked_for'], code: 'app.equipment.book.chooseFor' }]);
    if (!body) throw formProblem([{ path: ['amount'], code: 'app.equipment.book.amountNeeded' }]);
    let made: Booking;
    try {
      made = await unwrap(library.POST('/v1/bookings', { body }));
    } catch (error) {
      if (error instanceof ApiProblem && error.problem.status === 409) props.onRefused();
      throw error;
    }
    props.onBooked(made);
  }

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
          <dl className="described equipment-book-what">
            <div>
              <dt>{t('app.equipment.book.category')}</dt>
              <dd>{category.name}</dd>
            </div>
            <div>
              <dt>{t('app.equipment.book.when')}</dt>
              <dd>{spanText(tag, data.zone, props.start, props.end)}</dd>
            </div>
          </dl>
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
          <CheckLines check={check} requested={requested} notBack={notBack} name={item.name} />
        </Form>
      )}
    </Dialog>
  );
}

/** What the check says: that it needs approval, the warnings, an earlier loan not back, or why it would be refused. */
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
  return (
    <div className="equipment-check" role="status" aria-busy={checking || undefined}>
      {checking && lines.length === 0 && (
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
