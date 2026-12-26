/**
 * Changing a booking of Equipment & rooms (M10 spec §6.3): Equipment's own form with the booking in it, its times, how
 * many and the note; the item stays, since another item is another booking. The dry run is the change's, so the
 * booking's own time never counts as taken. Only what differs is sent, with the version the form opened with.
 *
 * - A room booked within one day has a day and two times, as Rooms' "Book"; anything else a first and a last day.
 * - A loan that is out keeps its start and how many (the server takes no other): only when it's due back changes.
 * - A start that hasn't been touched may be over: the booking has begun.
 * - A booking of several items, or of a series, has more than the form shows, and one that is cancelled, declined or
 *   returned is over: `changeable` says no.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { type Booking, changedPatch, type Problem, storedDraft, type Translator } from '@open-scheduler/core';
import { useState } from 'react';
import { Link } from 'react-router';
import { formProblem } from '../../admin/refusal';
import { ApiProblem, unwrap } from '../../api/problems';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { stale } from '../../reads/decide';
import { useClients } from '../../session/session';
import { Dialog } from '../../ui/dialog';
import { FieldGroup, TextAreaField } from '../../ui/field';
import { Form } from '../../ui/form';
import { Loaded } from '../../ui/loaded';
import { withoutNote } from '../parts/use-check';
import { localOf } from '../times';
import type { ChangeButtonProps } from '../words';
import {
  type BookItem,
  CheckLines,
  DayAndTimes,
  dayTimesOf,
  InEquipmentZone,
  MAX_NOTE,
  spanOf,
  spanText,
  startMoved,
  type Times,
  timesOfDay,
  useItemCheck,
  What,
  wrongTimes,
} from './book';
import { type EquipmentData, useEquipment } from './data';
import { DayAndTime } from './out-of-service';
import { CountField } from './parts';

/** Whether there is something to change, and the form can show all of `booking`: one item, on its own. */
export const changeable = (booking: Booking): boolean =>
  (booking.status === 'requested' || booking.status === 'confirmed') &&
  !booking.returned_at &&
  booking.resources.length === 1 &&
  !booking.series_id;

/** The category `booking` is of; undefined for an item out of service. */
export const categoryOf = (data: EquipmentData, booking: Booking) =>
  data.allCategories.find((category) => category.bookingType === booking.booking_type_id);

const isOut = (booking: Booking) => Boolean(booking.checked_out_at) && !booking.returned_at;

/** What a page says after a change: that it's changed, and that it waits for approval again when it didn't before. */
export function changedText(t: Translator['t'], before: Booking, after: Booking): string {
  const waits = after.status === 'requested' && before.status !== 'requested';
  return t(waits ? 'app.equipment.change.doneWaits' : 'app.equipment.change.done');
}

interface ChangeProps {
  data: EquipmentData;
  item: BookItem;
  booking: Booking;
  /** The booking's page, linked from the form where the page around it doesn't. */
  page?: string;
  /** The booking as it's saved, and what to say of it. */
  onChanged(booking: Booking, said: string): void;
  /** Somebody else changed it meanwhile. */
  onStale(): void;
  onClose(): void;
}

export function ChangeDialog(props: ChangeProps) {
  return (
    <InEquipmentZone zone={props.data.zone}>
      <ChangeForm {...props} />
    </InEquipmentZone>
  );
}

const nothing = () => undefined;

function ChangeForm(props: ChangeProps) {
  const { t, tag } = useI18n();
  const { library } = useClients();
  const { data, item, booking } = props;
  const { zone } = data;
  const category = categoryOf(data, booking);
  const out = isOut(booking);
  const [opened] = useState((): Times => {
    const [start, end] = [localOf(booking.start, zone), localOf(booking.end, zone)];
    return { startDay: start.day, startTime: start.time, endDay: end.day, endTime: end.time };
  });
  const [times, setTimes] = useState(opened);
  const [oneDay] = useState(() => {
    const day = timesOfDay(dayTimesOf(booking.start, booking.end, zone));
    return category?.preset === 'room' && !out && day.endDay === opened.endDay;
  });
  const held = booking.resources[0]?.amount ?? item.capacity;
  const [amountText, setAmountText] = useState(String(held));
  const [note, setNote] = useState(booking.description ?? '');

  // What the fields hold as they were is the booking's own instant, whatever they can't show of it (its seconds).
  const read = spanOf(times, zone, Date.now());
  const startKept = times.startDay === opened.startDay && times.startTime === opened.startTime;
  const endKept = times.endDay === opened.endDay && times.endTime === opened.endTime;
  const start = startKept ? booking.start : read.start;
  const end = endKept ? booking.end : read.end;
  const errors = { ...read.errors };
  if (startKept) delete errors.start;

  const several = item.capacity > 1 && !out;
  const amount = several ? Number(amountText) : held;
  const amountOk = !several || (Number.isInteger(amount) && amount >= 1);
  const wrong = wrongTimes(errors);
  const patch =
    start !== null && end !== null && wrong.length === 0 && amountOk
      ? changedPatch(
          {
            ...storedDraft(booking),
            start: new Date(start),
            end: new Date(end),
            description: note,
            ...(amount === held ? {} : { resources: [{ resourceId: item.id, amount }] }),
          },
          booking,
        )
      : null;
  const differs = patch !== null && Object.keys(patch).length > 0;
  const asked = patch && withoutNote(patch);
  const asks = asked !== null && Object.keys(asked).length > 0;
  const need = item.capacity > 1 ? amount : item.capacity;
  const { check, requested, notBack, refused } = useItemCheck(
    item,
    { body: asks ? asked : null, of: booking.id, start, end, need },
    nothing,
  );

  async function submit() {
    if (wrong.length > 0) throw formProblem(wrong);
    if (!patch || start === null || end === null) {
      throw formProblem([{ path: ['amount'], code: 'app.equipment.book.amountNeeded' }]);
    }
    if (!differs) return props.onClose();
    let made: Booking;
    try {
      made = await unwrap(
        library.PATCH('/v1/bookings/{booking_id}', {
          params: { path: { booking_id: booking.id }, header: { 'If-Match': `"${booking.version}"` } },
          body: patch,
        }),
      );
    } catch (error) {
      if (!(error instanceof ApiProblem)) throw error;
      if (stale(error.problem)) return props.onStale();
      if (error.problem.status !== 409) throw error;
      throw await refused(error, { start, end });
    }
    props.onChanged(made, changedText(t, booking, made));
  }

  if (!category) return null;
  const endField = (
    <DayAndTime
      name="end"
      dayLabel={t('app.equipment.find.endDay')}
      timeLabel={t('app.equipment.find.endTime')}
      day={times.endDay}
      time={times.endTime}
      step={category.minuteStep}
      error={errors.end && t(errors.end)}
      required
      onChange={(next) => setTimes({ ...times, endDay: next.day, endTime: next.time })}
    />
  );
  return (
    <Dialog title={t('app.equipment.change.title')} onClose={props.onClose}>
      <Form
        onSubmit={submit}
        submit={t('app.equipment.change.submit')}
        actions={
          <>
            <Button onClick={props.onClose}>{t('app.cancel')}</Button>
            {props.page && (
              <Button variant="text" component={Link} to={props.page}>
                {t('app.equipment.change.page')}
              </Button>
            )}
          </>
        }
      >
        <What
          data={data}
          item={item}
          category={category}
          name={item.name}
          when={out ? spanText(tag, zone, booking.start, booking.end) : null}
        />
        {oneDay ? (
          <DayAndTimes
            zone={zone}
            step={category.minuteStep}
            times={{ day: times.startDay, from: times.startTime, to: times.endTime }}
            errors={errors}
            onChange={(next) => setTimes(timesOfDay(next))}
          />
        ) : (
          <FieldGroup name="when" legend={t('app.equipment.book.when')}>
            <Box sx={{ display: 'grid', gap: 2 }}>
              {!out && (
                <DayAndTime
                  name="start"
                  dayLabel={t('app.equipment.find.startDay')}
                  timeLabel={t('app.equipment.find.startTime')}
                  day={times.startDay}
                  time={times.startTime}
                  step={category.minuteStep}
                  error={errors.start && t(errors.start)}
                  required
                  onChange={(next) => setTimes(startMoved(times, next, zone))}
                />
              )}
              {endField}
            </Box>
          </FieldGroup>
        )}
        {several && (
          <CountField
            name="amount"
            label={t('app.equipment.book.amount')}
            hint={t('app.equipment.book.amountHint', { capacity: item.capacity })}
            max={item.capacity}
            value={amountText}
            onChange={setAmountText}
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
        <CheckLines
          check={check}
          // One that waited before still does: nothing new to say.
          requested={requested && booking.status !== 'requested'}
          approval={t('app.equipment.change.approval')}
          notBack={asks && notBack}
          name={item.name}
        />
      </Form>
    </Dialog>
  );
}

/** What the form needs to be read, when that failed: its dialog with why. */
function Unread(props: { problem: Problem; reload(): void; onClose(): void }) {
  const { t } = useI18n();
  return (
    <Dialog title={t('app.equipment.change.title')} onClose={props.onClose}>
      <Loaded loading={false} problem={props.problem} reload={props.reload}>
        {null}
      </Loaded>
    </Dialog>
  );
}

/** `ChangeDialog` where the page has the booking alone: how many of its item there are is read as it opens. */
export function ChangeOf(props: Omit<ChangeProps, 'item'>) {
  const { library } = useClients();
  // As it was when the form opened: a change made meanwhile is found by its version.
  const [booking] = useState(props.booking);
  const id = booking.resources[0]?.resource_id ?? '';
  const read = useApi(
    (signal) => unwrap(library.GET('/v1/resources/{resource_id}', { params: { path: { resource_id: id } }, signal })),
    [library, id],
  );
  if (read.problem) return <Unread problem={read.problem} reload={read.reload} onClose={props.onClose} />;
  if (!read.data) return null;
  const { name, resource_type_id: category, capacity } = read.data;
  return <ChangeDialog {...props} booking={booking} item={{ id, name, category, capacity }} />;
}

/** "Change" on a booking's own page. What the form needs is read when it's pressed: most only read the page. */
export function EquipmentChangeButton(props: ChangeButtonProps) {
  const { t } = useI18n();
  const { products } = useClients();
  const { booking } = props;
  const [open, setOpen] = useState(false);
  // An item out of service is no category's booking: its page says when it's back, and the form is not for it.
  const equipment = useApi((signal) => unwrap(products.GET('/v1/plugins/products/equipment', { signal })), [products]);
  if (!equipment.data?.categories.some((category) => category.booking_type_id === booking.booking_type_id)) return null;
  return (
    <>
      <Button onClick={() => setOpen(true)}>{t('app.equipment.change.button')}</Button>
      {open && <Changing {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

function Changing(props: ChangeButtonProps & { onClose(): void }) {
  const { booking, onClose } = props;
  const equipment = useEquipment(booking.workspace_id);
  if (equipment.problem) return <Unread problem={equipment.problem} reload={equipment.reload} onClose={onClose} />;
  if (!equipment.data) return null;
  return (
    <ChangeOf
      data={equipment.data}
      booking={booking}
      onClose={onClose}
      onChanged={(changed, said) => {
        onClose();
        props.onChanged(changed, said);
      }}
      onStale={() => {
        onClose();
        props.onStale();
      }}
    />
  );
}
