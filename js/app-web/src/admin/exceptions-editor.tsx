/**
 * A calendar's exceptions (part H1 plan, Task 6, decision 8): rows of first and last day, name, closed or open these
 * hours (intervals, an end of 00:00 sent as `24:00`), and what the day counts as (`day_value`, 0 to 1, any decimal: a
 * stored 0.25 stays 0.25). Each row is a field (`exceptions.<i>`), its hours another, so the server's errors land.
 */
import { useState } from 'react';
import type { CalendarExceptionIn } from '../api/types';
import { useI18n } from '../i18n/provider';
import { Field, FieldGroup } from '../ui/field';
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

interface Interval {
  id: number;
  start: string;
  end: string;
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

export function ExceptionsEditor(props: { defaultValue: readonly CalendarExceptionIn[] }) {
  const { t } = useI18n();
  const [rows, setRows] = useState<Row[]>(() =>
    props.defaultValue.map((item) => ({
      id: fresh(),
      start: item.start_date,
      end: item.end_date,
      name: item.name ?? '',
      open: (item.hours ?? []).length > 0,
      hours: (item.hours ?? []).map((hours) => ({ id: fresh(), start: hours.start, end: hoursOut(hours.end) })),
      dayValue: String(item.day_value ?? 1),
    })),
  );
  const change = (id: number, update: (row: Row) => Row) =>
    setRows((current) => current.map((row) => (row.id === id ? update(row) : row)));

  return (
    <FieldGroup name="exceptions" legend={t('app.calendars.exceptions')} hint={t('app.calendars.exceptionsHint')}>
      {rows.map((row, index) => {
        const at = `exceptions.${index}`;
        return (
          <FieldGroup key={row.id} name={at} legend={t('app.calendars.exceptionRow', { n: index + 1 })}>
            <Field
              name={`${at}.start_date`}
              label={t('app.calendars.firstDay')}
              type="date"
              required
              value={row.start}
              onChange={(event) => {
                const value = event.currentTarget.value;
                change(row.id, (item) => ({ ...item, start: value, end: item.end || value }));
              }}
            />
            <Field
              name={`${at}.end_date`}
              label={t('app.calendars.lastDay')}
              type="date"
              required
              value={row.end}
              onChange={(event) => {
                const value = event.currentTarget.value;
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
            <div className="choices">
              {(['closed', 'hours'] as const).map((mode) => (
                <label key={mode} className="choice">
                  <input
                    type="radio"
                    name={`${at}.mode`}
                    value={mode}
                    checked={row.open === (mode === 'hours')}
                    onChange={() =>
                      change(row.id, (item) => ({
                        ...item,
                        open: mode === 'hours',
                        hours:
                          mode === 'hours' && item.hours.length === 0
                            ? [{ id: fresh(), start: '09:00', end: '17:00' }]
                            : item.hours,
                      }))
                    }
                  />{' '}
                  {t(`app.calendars.exception.${mode}`)}
                </label>
              ))}
            </div>
            {row.open && (
              <FieldGroup name={`${at}.hours`} legend={t('app.calendars.hours')}>
                {row.hours.map((interval, position) => (
                  <div key={interval.id} className="week-hours">
                    {(['start', 'end'] as const).map((side) => (
                      <Field
                        key={side}
                        name={`${at}.hours.${position}.${side}`}
                        label={t(`app.calendars.${side}`)}
                        type="time"
                        required
                        value={interval[side]}
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          change(row.id, (item) => ({
                            ...item,
                            hours: item.hours.map((hours) =>
                              hours.id === interval.id ? { ...hours, [side]: value } : hours,
                            ),
                          }));
                        }}
                      />
                    ))}
                    <button
                      type="button"
                      className="button"
                      onClick={() =>
                        change(row.id, (item) => ({
                          ...item,
                          hours: item.hours.filter((hours) => hours.id !== interval.id),
                        }))
                      }
                    >
                      {t('app.calendars.removeHours')}
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  className="button"
                  onClick={() =>
                    change(row.id, (item) => ({
                      ...item,
                      hours: [...item.hours, { id: fresh(), start: '09:00', end: '17:00' }],
                    }))
                  }
                >
                  {t('app.calendars.addHours')}
                </button>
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
            <p>
              <button
                type="button"
                className="button"
                onClick={() => setRows((current) => current.filter((item) => item.id !== row.id))}
              >
                {t('app.calendars.removeException')}
              </button>
            </p>
          </FieldGroup>
        );
      })}
      <button
        type="button"
        className="button"
        onClick={() =>
          setRows((current) => [
            ...current,
            { id: fresh(), start: '', end: '', name: '', open: false, hours: [], dayValue: '1' },
          ])
        }
      >
        {t('app.calendars.addException')}
      </button>
    </FieldGroup>
  );
}
