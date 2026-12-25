/**
 * "Take out of service" on an item's page, for desk staff (M10 spec §6.2, §6.3): from now or a planned start, until
 * reopened or an end, in Equipment's zone; how many of an item with several pieces (empty: all that are still in
 * service then); and a note, which everyone who can see the item reads. The plugin's route saves it over the bookings
 * the item has, which stay; the page then lists those that can't take place as booked, as Today at the desk does.
 *
 * Also `DayAndTime`, a day and a time picked in Equipment's zone, which the item's own "Book" uses too.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormHelperText from '@mui/material/FormHelperText';
import Typography from '@mui/material/Typography';
import type { Booking } from '@open-scheduler/core';
import { useEffect, useId, useRef, useState } from 'react';
import { ChoiceLine, ChoiceList } from '../../admin/choices';
import type { ProductsClient } from '../../api/clients';
import { ApiProblem, unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { MAX_PAGES } from '../../reads/pages';
import { useClients } from '../../session/session';
import { DayField, TimeField } from '../../ui/day-field';
import { Dialog } from '../../ui/dialog';
import { FieldGroup, TextAreaField } from '../../ui/field';
import { Form, useFormState } from '../../ui/form';
import { Notice } from '../../ui/notice';
import type { EquipmentData } from './data';
import { InTheWay as Overlapping } from './desk-rows';
import { instantOrNull, openingTimes } from './find';
import { CountField } from './parts';

type Outage = components['schemas']['OutageOut'];
type OutageIn = components['schemas']['OutageIn'];

export interface OutItem {
  id: string;
  name: string;
  capacity: number;
}

const MAX_NOTE = 2000;
/** A planned window starts on the hour after now, by default. */
const HOUR = 60;

/**
 * A day and a time, in Equipment's zone, side by side; `name` is what a refusal names (the form's focus lands on the
 * day), `error` a text of the page's own. What is wrong with the two is said once, under both.
 */
export function DayAndTime(props: {
  name: string;
  dayLabel: string;
  timeLabel: string;
  day: string;
  time: string;
  /** In minutes. */
  step: number;
  error?: string | undefined;
  /** Neither can be left empty, so neither has a clear button. */
  required?: boolean;
  onChange(next: { day: string; time: string }): void;
}) {
  const { errors } = useFormState();
  const id = useId();
  const error = props.error ?? errors[props.name];
  const shared = { error, errorId: id, showError: false, required: props.required ?? false };
  return (
    <Box
      data-field={props.name}
      sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 7fr) minmax(0, 6fr)', gap: 1.5, alignItems: 'start' }}
    >
      <DayField
        {...shared}
        name={`${props.name}_day`}
        label={props.dayLabel}
        value={props.day}
        onChange={(day) => props.onChange({ day, time: props.time })}
      />
      <TimeField
        {...shared}
        name={`${props.name}_time`}
        label={props.timeLabel}
        step={props.step}
        value={props.time}
        onChange={(time) => props.onChange({ day: props.day, time })}
      />
      {error && (
        <FormHelperText id={id} error className="field-error" sx={{ gridColumn: '1 / -1', mt: -1 }}>
          {error}
        </FormHelperText>
      )}
    </Box>
  );
}

/** "Take out of service", its dialog, and after it what it says: done, and the bookings in the way. */
export function TakeOutOfService(props: { organization: string; data: EquipmentData; item: OutItem; onTaken(): void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [taken, setTaken] = useState<Booking | null>(null);
  const status = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (taken) status.current?.focus();
  }, [taken]);
  return (
    <Box sx={{ display: 'grid', justifyItems: 'start', gap: 1.5 }}>
      <Button onClick={() => setOpen(true)}>{t('app.equipment.item.takeOut')}</Button>
      {taken && (
        <>
          <Notice kind="success" role="status" tabIndex={-1} ref={status}>
            {t('app.equipment.item.takenOut', { name: props.item.name })}
          </Notice>
          <InTheWay key={taken.id} organization={props.organization} zone={props.data.zone} outage={taken.id} />
        </>
      )}
      {open && (
        <OutOfServiceDialog
          data={props.data}
          item={props.item}
          onDone={(made) => {
            setTaken(made);
            setOpen(false);
            props.onTaken();
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </Box>
  );
}

type From = 'now' | 'planned';
type Until = 'reopened' | 'end';

function OutOfServiceDialog(props: {
  data: EquipmentData;
  item: OutItem;
  onDone(made: Booking): void;
  onClose(): void;
}) {
  const { t } = useI18n();
  const { products } = useClients();
  const { data, item } = props;
  const several = item.capacity > 1;
  const [defaults] = useState(() => openingTimes(data.zone, HOUR, null, Date.now()));
  const [from, setFrom] = useState<From>('now');
  const [until, setUntil] = useState<Until>('reopened');
  const [start, setStart] = useState({ day: defaults.startDay, time: defaults.startTime });
  const [end, setEnd] = useState({ day: defaults.endDay, time: defaults.endTime });
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');

  async function submit() {
    const body: OutageIn = {};
    const wrong: { path: string[]; code: string; params?: Record<string, unknown> }[] = [];
    const now = Date.now();
    let begins = now;
    if (from === 'planned') {
      const at = instantOrNull(start.day, start.time, data.zone);
      if (at === null) wrong.push({ path: ['start'], code: 'app.equipment.find.incomplete' });
      else if (Date.parse(at) < now) wrong.push({ path: ['start'], code: 'app.equipment.find.over' });
      else {
        body.start = at;
        begins = Date.parse(at);
      }
    }
    if (until === 'end') {
      const at = instantOrNull(end.day, end.time, data.zone);
      if (at === null) wrong.push({ path: ['end'], code: 'app.equipment.find.incomplete' });
      else if (Date.parse(at) <= begins) wrong.push({ path: ['end'], code: 'app.equipment.find.endBeforeStart' });
      else body.end = at;
    }
    if (several && amount.trim() !== '') {
      const count = Number(amount);
      if (Number.isInteger(count) && count >= 1 && count <= item.capacity) body.amount = count;
      else
        wrong.push({ path: ['amount'], code: 'app.equipment.item.amountNeeded', params: { capacity: item.capacity } });
    }
    if (note.trim()) body.note = note.trim();
    if (wrong.length > 0) throw ownProblem(wrong);
    const made = await unwrap(
      products.POST('/v1/plugins/products/equipment/items/{resource_id}/out-of-service', {
        params: { path: { resource_id: item.id } },
        body,
      }),
    );
    props.onDone(made);
  }

  const cancel = (
    <Button variant="text" onClick={props.onClose}>
      {t('app.cancel')}
    </Button>
  );
  return (
    <Dialog title={t('app.equipment.item.takeOutTitle', { name: item.name })} onClose={props.onClose}>
      <Form onSubmit={submit} submit={t('app.equipment.item.takeOut')} actions={cancel}>
        <Choice<From>
          name="from"
          legend={t('app.equipment.item.from')}
          value={from}
          choices={[
            ['now', t('app.equipment.item.fromNow')],
            ['planned', t('app.equipment.item.fromPlanned')],
          ]}
          onChange={setFrom}
        />
        {from === 'planned' && (
          <DayAndTime
            name="start"
            dayLabel={t('app.equipment.find.startDay')}
            timeLabel={t('app.equipment.find.startTime')}
            day={start.day}
            time={start.time}
            step={1}
            onChange={setStart}
          />
        )}
        <Choice<Until>
          name="until"
          legend={t('app.equipment.item.until')}
          value={until}
          choices={[
            ['reopened', t('app.equipment.item.untilReopened')],
            ['end', t('app.equipment.item.untilEnd')],
          ]}
          onChange={setUntil}
        />
        {until === 'end' && (
          <DayAndTime
            name="end"
            dayLabel={t('app.equipment.find.endDay')}
            timeLabel={t('app.equipment.find.endTime')}
            day={end.day}
            time={end.time}
            step={1}
            onChange={setEnd}
          />
        )}
        {several && (
          <CountField
            name="amount"
            label={t('app.equipment.item.amount')}
            hint={t('app.equipment.item.amountHint', { capacity: item.capacity })}
            max={item.capacity}
            value={amount}
            onChange={setAmount}
          />
        )}
        <TextAreaField
          name="note"
          label={t('app.equipment.item.note')}
          hint={t('app.equipment.item.noteHint')}
          rows={2}
          maxLength={MAX_NOTE}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
      </Form>
    </Dialog>
  );
}

/** A form's own problem (nothing sent), each item's text at its field. */
function ownProblem(items: readonly { path: string[]; code: string; params?: Record<string, unknown> }[]) {
  return new ApiProblem({
    status: 422,
    title: '',
    code: 'validation_failed',
    detail: '',
    params: {},
    errors: items.map((item) => ({ code: item.code, path: item.path, params: item.params ?? {} })),
  });
}

function Choice<T extends string>(props: {
  name: string;
  legend: string;
  value: T;
  choices: readonly (readonly [T, string])[];
  onChange(value: T): void;
}) {
  return (
    <FieldGroup name={props.name} legend={props.legend}>
      {/* Side by side, so that the whole form fits a laptop's screen; under each other on a phone. */}
      <ChoiceList sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 3 }}>
        {props.choices.map(([value, label]) => (
          <ChoiceLine
            key={value}
            kind="radio"
            name={props.name}
            value={value}
            label={label}
            checked={props.value === value}
            onChange={() => props.onChange(value)}
          />
        ))}
      </ChoiceList>
    </FieldGroup>
  );
}

/** The outage `id` as the desk's list has it, page by page until it is found; null when it isn't there. */
async function findOutage(products: ProductsClient, id: string, signal: AbortSignal): Promise<Outage | null> {
  let cursor: string | null = null;
  for (let read = 0; read < MAX_PAGES; read += 1) {
    const page: components['schemas']['OutagePage'] = await unwrap(
      products.GET('/v1/plugins/products/equipment/outages', { params: { query: cursor ? { cursor } : {} }, signal }),
    );
    const found = page.items.find((each) => each.booking.id === id);
    if (found) return found;
    cursor = page.next_cursor ?? null;
    if (cursor === null) return null;
  }
  return null;
}

/** The bookings that can't take place as booked now that it is out of service, each a link to the booking. */
function InTheWay(props: { organization: string; zone: string; outage: string }) {
  const { t } = useI18n();
  const { products } = useClients();
  const read = useApi((signal) => findOutage(products, props.outage, signal), [products, props.outage]);
  if (read.problem) return <Notice kind="error">{t('app.equipment.item.inTheWayFailed')}</Notice>;
  if (read.loading) return null;
  const outage = read.data;
  if (!outage || outage.overlapping_count === 0) {
    return <Typography>{t('app.equipment.item.noneInTheWay')}</Typography>;
  }
  return (
    <Overlapping
      organization={props.organization}
      zone={props.zone}
      overlapping={outage.overlapping}
      more={outage.overlapping_count - outage.overlapping.length}
    />
  );
}
