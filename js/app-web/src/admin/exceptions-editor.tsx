/**
 * A calendar's exceptions: rows of first and last day, name, closed or open these
 * hours (intervals, an end of 00:00 sent as `24:00`), and what the day counts as (`day_value`, 0 to 1, any decimal: a
 * stored 0.25 stays 0.25). Each row is a field (`exceptions.<i>`), its hours another, so the server's errors land.
 */
import Button from '@mui/material/Button';
import { useState } from 'react';
import type { CalendarExceptionIn } from '../api/types';
import { useI18n } from '../i18n/provider';
import { CONTROL, CONTROL_TOUCH, TOUCH } from '../theme/theme';
import { DayField } from '../ui/day-field';
import { Field, FieldGroup } from '../ui/field';
import { ChoiceLine, ChoiceList } from './choices';
import { HoursLines, type Interval, intervalOf, NINE_TO_FIVE } from './hours-lines';
import { FRAMED } from './rows';
import { hoursIn, hoursOut } from './week-editor';

function text(data: FormData, name: string): string {
  const value = data.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/** The rows an `ExceptionsEditor` holds, as the body's `exceptions`. */
export function exceptionsOf(data: FormData): CalendarExceptionIn[] {
  const found: CalendarExceptionIn[] = [];
  for (let index = 0; data.has(`exceptions.${index}.start_date`); index += 1) {
    const at = `exceptions.${index}`;
    const hours: { start: string; end: string }[] = [];
    if (text(data, `${at}.mode`) === 'hours') {
      for (let position = 0; data.has(`${at}.hours.${position}.start`); position += 1) {
        hours.push({
          start: text(data, `${at}.hours.${position}.start`),
          end: hoursIn(text(data, `${at}.hours.${position}.end`)),
        });
      }
    }
    const value = text(data, `${at}.day_value`);
    found.push({
      start_date: text(data, `${at}.start_date`),
      end_date: text(data, `${at}.end_date`),
      name: text(data, `${at}.name`),
      hours,
      day_value: value === '' ? 1 : Number(value),
    });
  }
  return found;
}

/** Exceptions as the library compares them: defaults spelled out, ends as the library writes them. */
export function normalExceptions(exceptions: readonly CalendarExceptionIn[]) {
  return exceptions.map((item) => ({
    start_date: item.start_date,
    end_date: item.end_date,
    name: item.name ?? '',
    hours: (item.hours ?? []).map((hours) => ({ start: hours.start, end: hoursIn(hours.end) })),
    day_value: item.day_value ?? 1,
  }));
}

interface Row {
  id: number;
  start: string;
  end: string;
  name: string;
  open: boolean;
  hours: Interval[];
  dayValue: string;
}

let next = 0;
function fresh(): number {
  next += 1;
  return next;
}

/**
 * On a phone the button that adds hours stands in the name's line, which is as high as that. The name floats there:
 * what is placed in a fieldset is placed under its legend, unless that floats.
 */
const NAME_LINE = {
  '& > legend': {
    float: { xs: 'left', sm: 'none' },
    lineHeight: { xs: `${CONTROL}px`, sm: 'inherit' },
    mb: { xs: 0, sm: 0.75 },
  },
  '& > legend ~ *': { clear: { xs: 'both', sm: 'none' } },
  [TOUCH]: { '& > legend': { lineHeight: { xs: `${CONTROL_TOUCH}px`, sm: 'inherit' } } },
};

/** `words`: whose texts name the list, its rows and their buttons: a calendar's exceptions, or a location's days off. */
export function ExceptionsEditor(props: {
  defaultValue: readonly CalendarExceptionIn[];
  words?: 'app.calendars' | 'app.locations';
}) {
  const { t } = useI18n();
  const { words = 'app.calendars' } = props;
  const [rows, setRows] = useState<Row[]>(() =>
    props.defaultValue.map((item) => ({
      id: fresh(),
      start: item.start_date,
      end: item.end_date,
      name: item.name ?? '',
      open: (item.hours ?? []).length > 0,
      hours: (item.hours ?? []).map((hours) => intervalOf({ start: hours.start, end: hoursOut(hours.end) })),
      dayValue: String(item.day_value ?? 1),
    })),
  );
  const change = (id: number, update: (row: Row) => Row) =>
    setRows((current) => current.map((row) => (row.id === id ? update(row) : row)));

  return (
    <FieldGroup name="exceptions" legend={t(`${words}.exceptions`)} hint={t('app.calendars.exceptionsHint')}>
      {rows.map((row, index) => {
        const at = `exceptions.${index}`;
        return (
          <FieldGroup key={row.id} name={at} legend={t(`${words}.exceptionRow`, { n: index + 1 })} sx={FRAMED}>
            <DayField
              name={`${at}.start_date`}
              label={t('app.calendars.firstDay')}
              required
              value={row.start}
              onChange={(value) => {
                change(row.id, (item) => ({ ...item, start: value, end: item.end || value }));
              }}
            />
            <DayField
              name={`${at}.end_date`}
              label={t('app.calendars.lastDay')}
              required
              value={row.end}
              onChange={(value) => {
                change(row.id, (item) => ({ ...item, end: value }));
              }}
            />
            <Field
              name={`${at}.name`}
              label={t('app.calendars.exceptionName')}
              autoComplete="off"
              value={row.name}
              onChange={(event) => {
                const value = event.currentTarget.value;
                change(row.id, (item) => ({ ...item, name: value }));
              }}
            />
            <ChoiceList sx={{ mb: 1.75 }}>
              {(['closed', 'hours'] as const).map((mode) => (
                <ChoiceLine
                  key={mode}
                  kind="radio"
                  name={`${at}.mode`}
                  value={mode}
                  label={t(`app.calendars.exception.${mode}`)}
                  checked={row.open === (mode === 'hours')}
                  onChange={() =>
                    change(row.id, (item) => ({
                      ...item,
                      open: mode === 'hours',
                      hours: mode === 'hours' && item.hours.length === 0 ? [intervalOf(NINE_TO_FIVE)] : item.hours,
                    }))
                  }
                />
              ))}
            </ChoiceList>
            {row.open && (
              <FieldGroup name={`${at}.hours`} legend={t('app.calendars.hours')} sx={NAME_LINE}>
                <HoursLines
                  name={`${at}.hours`}
                  hours={row.hours}
                  onChange={(update) => change(row.id, (item) => ({ ...item, hours: update(item.hours) }))}
                />
              </FieldGroup>
            )}
            <Field
              name={`${at}.day_value`}
              label={t('app.calendars.countsAs')}
              hint={t('app.calendars.countsAsHint')}
              type="number"
              min="0"
              max="1"
              step="any"
              value={row.dayValue}
              onChange={(event) => {
                const value = event.currentTarget.value;
                change(row.id, (item) => ({ ...item, dayValue: value }));
              }}
            />
            <Button onClick={() => setRows((current) => current.filter((item) => item.id !== row.id))}>
              {t(`${words}.removeException`)}
            </Button>
          </FieldGroup>
        );
      })}
      <Button
        onClick={() =>
          setRows((current) => [
            ...current,
            { id: fresh(), start: '', end: '', name: '', open: false, hours: [], dayValue: '1' },
          ])
        }
      >
        {t(`${words}.addException`)}
      </Button>
    </FieldGroup>
  );
}
