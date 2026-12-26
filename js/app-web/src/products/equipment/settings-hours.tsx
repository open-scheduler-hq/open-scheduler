/**
 * The general opening hours in Equipment's Settings (M10 spec §6.2): the product's calendar with its public holidays
 * and closed days, saved together in one write. A closing time before the opening is said at its field before anything
 * is sent. Days with other hours, set in Advanced, are listed and sent back as they are.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { dateFormat } from '@open-scheduler/core';
import { useId, useState } from 'react';
import { HolidaysEditor, holidaysOf, normalHolidays } from '../../admin/holidays-editor';
import { formProblem } from '../../admin/refusal';
import { FRAMED } from '../../admin/rows';
import { DAYS, normalWeeks, WeekEditor, weeksOf } from '../../admin/week-editor';
import { ApiProblem, unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import type { WeekPatternIn } from '../../api/types';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { DayField } from '../../ui/day-field';
import { Field, FieldGroup } from '../../ui/field';
import { Form } from '../../ui/form';
import { Hint } from '../../ui/hint';
import { Loaded } from '../../ui/loaded';
import { Halves } from '../../ui/settings-columns';
import { Section, useStatus } from '../parts/section';
import { useStored } from '../use-stored';

type Schemas = components['schemas'];
type CalendarException = Schemas['CalendarExceptionIn'];
export interface Problem {
  path: string[];
  code: string;
}

/** The problems `read` throws (a form's own), gathered rather than thrown, so the form says all of them at once. */
export function gather<T>(read: () => T, into: Problem[]): T | null {
  try {
    return read();
  } catch (error) {
    if (!(error instanceof ApiProblem) || !error.problem.errors?.length) throw error;
    into.push(...error.problem.errors.map((item) => ({ path: item.path.map(String), code: item.code })));
    return null;
  }
}

/** Each opening's times given, and its closing after its opening, said at the field (`name`: the editor's). */
export function hoursProblems(weeks: readonly WeekPatternIn[], name: string): Problem[] {
  const found: Problem[] = [];
  weeks.forEach((week, index) => {
    for (const day of DAYS) {
      (week.days?.[day] ?? []).forEach((hours, at) => {
        const path = [name, String(index), 'days', day, String(at)];
        if (!hours.start) found.push({ path: [...path, 'start'], code: 'app.equipment.settings.timeRequired' });
        if (!hours.end) found.push({ path: [...path, 'end'], code: 'app.equipment.settings.timeRequired' });
        else if (hours.start && hours.end <= hours.start) {
          // An end of midnight is `24:00` by now, after every opening.
          found.push({ path: [...path, 'end'], code: 'app.equipment.settings.closesBeforeOpens' });
        }
      });
    }
  });
  return found;
}

/** The weeks of the `WeekEditor` named `name`, its problems added to `problems`. */
export function readWeeks(data: FormData, name: string, problems: Problem[]): WeekPatternIn[] | null {
  const weeks = gather(() => weeksOf(data, name), problems);
  if (weeks) problems.push(...hoursProblems(weeks, name));
  return weeks;
}

const hasHours = (exception: CalendarException) => (exception.hours ?? []).length > 0;

/** An exception as the library compares them: defaults spelled out. */
const exceptionKey = (exception: CalendarException) =>
  JSON.stringify([
    exception.start_date,
    exception.end_date,
    exception.name ?? '',
    (exception.hours ?? []).map((hours) => [hours.start, hours.end]),
    exception.day_value ?? 1,
  ]);
const sameExceptions = (a: readonly CalendarException[], b: readonly CalendarException[]) =>
  JSON.stringify(a.map(exceptionKey).sort()) === JSON.stringify(b.map(exceptionKey).sort());

/**
 * The closed days of a `ClosedDays` editor: first day (required), last day (the first when empty, never before it) and
 * name, each a closed exception; one that was stored keeps the rest of it (`stored`: every stored exception).
 */
export function closedDaysOf(
  data: FormData,
  stored: readonly CalendarException[],
  problems: Problem[],
): CalendarException[] {
  const text = (name: string) => String(data.get(name) ?? '').trim();
  const days: CalendarException[] = [];
  for (let index = 0; data.has(`exceptions.${index}.start_date`); index += 1) {
    const at = `exceptions.${index}`;
    const first = text(`${at}.start_date`);
    const last = text(`${at}.end_date`) || first;
    if (!first) {
      problems.push({
        path: ['exceptions', String(index), 'start_date'],
        code: 'app.equipment.settings.firstDayRequired',
      });
    } else if (last < first) {
      problems.push({
        path: ['exceptions', String(index), 'end_date'],
        code: 'app.equipment.settings.lastBeforeFirst',
      });
    }
    const origin = text(`${at}.origin`);
    const kept = origin === '' ? undefined : stored[Number(origin)];
    days.push({ ...kept, start_date: first, end_date: last, name: text(`${at}.name`), hours: [] });
  }
  return days;
}

interface ClosedRow {
  id: number;
  first: string;
  last: string;
  name: string;
  /** Its index among the stored exceptions; null for a new one. */
  origin: number | null;
}

let next = 0;

/**
 * Closed days, rows of first day, last day and name, named as the body sends them (`exceptions.0.start_date`), so the
 * server's refusals land at them: the closed days go first, before the days with other hours.
 */
function ClosedDays(props: { defaultValue: readonly CalendarException[] }) {
  const { t } = useI18n();
  const [rows, setRows] = useState<ClosedRow[]>(() =>
    props.defaultValue.flatMap((exception, origin) => {
      if (hasHours(exception)) return [];
      next += 1;
      return [{ id: next, first: exception.start_date, last: exception.end_date, name: exception.name ?? '', origin }];
    }),
  );
  const change = (id: number, update: Partial<ClosedRow>) =>
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...update } : row)));
  return (
    <FieldGroup
      name="closed"
      legend={t('app.equipment.settings.closedDays')}
      hint={t('app.equipment.settings.closedDaysHint')}
    >
      {rows.map((row, index) => {
        const at = `exceptions.${index}`;
        return (
          <FieldGroup
            key={row.id}
            name={at}
            legend={t('app.equipment.settings.closedDay', { n: index + 1 })}
            sx={FRAMED}
          >
            <Box
              data-closed-day=""
              sx={{
                display: 'flex',
                flexWrap: 'wrap',
                // A field's refusal stands under it; the others stay where they are.
                alignItems: 'flex-start',
                gap: '12px 12px',
                '& > .field': { flex: '1 1 10rem' },
                // In line with the fields' boxes, which stand under their labels.
                '& > button': { alignSelf: 'flex-end' },
              }}
            >
              {/* In here, not right after the legend: the frame starts a new line with what follows that. */}
              <input type="hidden" name={`${at}.origin`} value={row.origin ?? ''} />
              <DayField
                name={`${at}.start_date`}
                label={t('app.equipment.settings.firstDay')}
                value={row.first}
                onChange={(value) => change(row.id, { first: value })}
              />
              <DayField
                name={`${at}.end_date`}
                label={t('app.equipment.settings.lastDay')}
                value={row.last}
                onChange={(value) => change(row.id, { last: value })}
              />
              <Field
                name={`${at}.name`}
                label={t('app.equipment.settings.dayName')}
                value={row.name}
                onChange={(event) => change(row.id, { name: event.currentTarget.value })}
              />
              <Button onClick={() => setRows((current) => current.filter((item) => item.id !== row.id))}>
                {t('app.equipment.settings.removeClosedDay')}
              </Button>
            </Box>
          </FieldGroup>
        );
      })}
      <Button
        onClick={() => {
          next += 1;
          setRows((current) => [...current, { id: next, first: '', last: '', name: '', origin: null }]);
        }}
      >
        {t('app.equipment.settings.addClosedDay')}
      </Button>
    </FieldGroup>
  );
}

/** The days with other hours, set in Advanced: listed, never changed here. */
function OtherDays(props: { days: readonly CalendarException[] }) {
  const { t, tag } = useI18n();
  const id = useId();
  if (props.days.length === 0) return null;
  const format = dateFormat(tag, { dateStyle: 'medium', timeZone: 'UTC' });
  const day = (text: string) => new Date(`${text}T00:00:00Z`);
  return (
    <Box sx={{ mb: 2.5 }}>
      <Typography id={id} variant="subtitle2" component="p">
        {t('app.equipment.settings.otherDays')}
      </Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        {t('app.equipment.settings.otherDaysHint')}
      </Typography>
      <Box component="ul" aria-labelledby={id} sx={{ my: 1, pl: 2.5 }}>
        {props.days.map((exception) => {
          const values = {
            days: format.formatRange(day(exception.start_date), day(exception.end_date)),
            hours: (exception.hours ?? []).map((hours) => `${hours.start}–${hours.end}`).join(', '),
            name: exception.name ?? '',
          };
          return (
            <li key={exceptionKey(exception)}>
              {t(values.name ? 'app.equipment.settings.otherDayNamed' : 'app.equipment.settings.otherDay', values)}
            </li>
          );
        })}
      </Box>
    </Box>
  );
}

/** The general opening hours, their public holidays and closed days: one form, one write. */
export function OpeningHoursSection(props: { zone: string }) {
  const { t } = useI18n();
  const { products } = useClients();
  const status = useStatus();
  const read = useApi((signal) => unwrap(products.GET('/v1/plugins/products/equipment/hours', { signal })), [products]);
  const [stored, store] = useStored(read.data);

  const save = async (form: FormData) => {
    if (!stored) return;
    status.say(null);
    const problems: Problem[] = [];
    const weeks = readWeeks(form, 'weeks', problems);
    const holidays = gather(() => holidaysOf(form), problems);
    const closed = closedDaysOf(form, stored.exceptions, problems);
    if (problems.length > 0 || !weeks || !holidays) throw formProblem(problems);
    const exceptions = [...closed, ...stored.exceptions.filter(hasHours)];
    if (
      JSON.stringify(normalWeeks(weeks)) === JSON.stringify(normalWeeks(stored.weeks as WeekPatternIn[])) &&
      JSON.stringify(normalHolidays(holidays)) === JSON.stringify(normalHolidays(stored.holidays)) &&
      sameExceptions(exceptions, stored.exceptions)
    ) {
      status.say(t('app.admin.unchanged'));
      return;
    }
    const answer = await unwrap(
      products.PUT('/v1/plugins/products/equipment/hours', { body: { weeks, holidays, exceptions } }),
    );
    store(() => answer);
    status.say(t('app.admin.saved'), true);
    read.reload();
  };

  return (
    <Section title={t('app.equipment.settings.hours')} status={status}>
      <Loaded loading={read.loading && !stored} problem={stored ? null : read.problem} reload={read.reload}>
        {stored && (
          <Form
            key={JSON.stringify(stored)}
            label={t('app.equipment.settings.hours')}
            submit={t('app.save')}
            onSubmit={save}
          >
            <Hint sx={{ mb: 1.5 }}>{t('app.equipment.settings.hoursHint', { zone: props.zone })}</Hint>
            <Halves>
              <FieldGroup name="weeks" legend={t('app.equipment.settings.weeks')}>
                <WeekEditor
                  name="weeks"
                  defaultValue={stored.weeks as WeekPatternIn[]}
                  none={t('app.equipment.settings.closed')}
                />
              </FieldGroup>
              <Box sx={{ display: 'grid', gap: '18px', '& > *': { minWidth: 0 } }}>
                <HolidaysEditor defaultValue={stored.holidays} />
                <ClosedDays defaultValue={stored.exceptions} />
                <OtherDays days={stored.exceptions.filter(hasHours)} />
              </Box>
            </Halves>
          </Form>
        )}
      </Loaded>
    </Section>
  );
}
