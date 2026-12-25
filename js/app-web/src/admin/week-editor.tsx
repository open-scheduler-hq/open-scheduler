/**
 * A calendar's working weeks: week patterns, the first "Always" (the library needs
 * exactly one without a date), each later one from a required date; seven days of intervals, added and removed, and
 * "Copy Monday to Tuesday–Friday". An end of 00:00 means midnight: it's sent as `24:00`, and a stored `24:00` shows as
 * 00:00 (a time field can't show 24:00). Controls are named by the body's paths (`weeks.1.from`,
 * `weeks.0.days.mon.2.end`), and each day is a field (`weeks.0.days.mon`), so the server's errors land at them.
 */
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import { useState } from 'react';
import type { WeekPatternIn } from '../api/types';
import { useI18n } from '../i18n/provider';
import { Actions } from '../ui/actions';
import { DayField, TimeField } from '../ui/day-field';
import { FieldGroup } from '../ui/field';
import { formProblem } from './refusal';
import { FRAMED, Line, RemoveHours } from './rows';

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Day = (typeof DAYS)[number];

/** An end as the library takes it: midnight (`00:00`) is the day's end, `24:00`. */
export function hoursIn(end: string): string {
  return end === '00:00' ? '24:00' : end;
}

/** An end as a time field shows it: the library's `24:00` is `00:00`. */
export function hoursOut(end: string): string {
  return end === '24:00' ? '00:00' : end;
}

const NINE_TO_FIVE = { start: '09:00', end: '17:00' };

/** The working week a new calendar starts with: Monday to Friday, 9 to 5. */
export const OFFICE_WEEK: WeekPatternIn = {
  from: null,
  days: { mon: [NINE_TO_FIVE], tue: [NINE_TO_FIVE], wed: [NINE_TO_FIVE], thu: [NINE_TO_FIVE], fri: [NINE_TO_FIVE] },
};

/** A day's name in the UI's language (2024-01-01 was a Monday). */
export function dayName(tag: string, index: number): string {
  return new Intl.DateTimeFormat(tag, { weekday: 'long', timeZone: 'UTC' }).format(Date.UTC(2024, 0, 1 + index));
}

/**
 * The base pattern (no date) first, the others in their order: the library takes a pattern by its date, not its place,
 * and keeps them as sent, so one made through the API may hold the base anywhere.
 */
export function baseFirst<T extends { from?: string | null }>(weeks: readonly T[]): T[] {
  return [...weeks.filter((week) => !week.from), ...weeks.filter((week) => week.from)];
}

/** Weeks as the library compares them: in date order, no empty day, ends as the library writes them. */
export function normalWeeks(weeks: readonly WeekPatternIn[]): WeekPatternIn[] {
  const inOrder = [...weeks].sort((a, b) => (a.from ?? '').localeCompare(b.from ?? ''));
  return inOrder.map((week) => {
    const days: NonNullable<WeekPatternIn['days']> = {};
    for (const day of DAYS) {
      const hours = week.days?.[day] ?? [];
      if (hours.length > 0) days[day] = hours.map((item) => ({ start: item.start, end: hoursIn(item.end) }));
    }
    return { from: week.from ?? null, days };
  });
}

function text(data: FormData, name: string): string {
  const value = data.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/** The patterns a `WeekEditor` named `name` holds; a later pattern without its date is refused at it. */
export function weeksOf(data: FormData, name: string): WeekPatternIn[] {
  const weeks: WeekPatternIn[] = [];
  const refused: { path: string[]; code: string }[] = [];
  for (let index = 0; data.has(`${name}.${index}.pattern`); index += 1) {
    const from = index === 0 ? null : text(data, `${name}.${index}.from`) || null;
    if (index > 0 && from === null)
      refused.push({ path: [name, String(index), 'from'], code: 'app.calendars.fromRequired' });
    const days: NonNullable<WeekPatternIn['days']> = {};
    for (const day of DAYS) {
      const hours: { start: string; end: string }[] = [];
      for (let at = 0; data.has(`${name}.${index}.days.${day}.${at}.start`); at += 1) {
        const prefix = `${name}.${index}.days.${day}.${at}`;
        hours.push({ start: text(data, `${prefix}.start`), end: hoursIn(text(data, `${prefix}.end`)) });
      }
      if (hours.length > 0) days[day] = hours;
    }
    weeks.push({ from, days });
  }
  if (refused.length > 0) throw formProblem(refused);
  return weeks;
}

interface Interval {
  id: number;
  start: string;
  end: string;
}

interface Pattern {
  id: number;
  from: string;
  days: Record<Day, Interval[]>;
}

let next = 0;
function fresh(): number {
  next += 1;
  return next;
}

function patternOf(week: WeekPatternIn): Pattern {
  const days = Object.fromEntries(
    DAYS.map((day) => [
      day,
      (week.days?.[day] ?? []).map((item) => ({ id: fresh(), start: item.start, end: hoursOut(item.end) })),
    ]),
  ) as Record<Day, Interval[]>;
  return { id: fresh(), from: week.from ?? '', days };
}

/** A pattern: a fieldset in a frame, as a `FieldGroup` in one is; it is no field itself, only its days are. */
const PatternFrame = styled('fieldset')(({ theme }) => ({
  ...theme.unstable_sx(FRAMED),
  minWidth: 0,
  margin: '0 0 12px',
  '& > legend': { ...theme.typography.subtitle1, float: 'left', width: '100%', padding: 0, marginBottom: 10 },
  '& > legend ~ *': { clear: 'both' },
}));

/** The days under each other, a hairline between two; where there is room, a day's name stands beside its hours. */
const DayList = styled('div')(({ theme }) => ({
  containerType: 'inline-size',
  marginBlock: 12,
  '& > fieldset': { paddingBlock: 10, borderTop: `1px solid ${(theme.vars ?? theme).palette.divider}` },
  // Below the line, not in it, as a fieldset draws it.
  '& > fieldset > legend': { float: 'left', width: '100%', marginBottom: 6 },
  '& > fieldset > legend + *': { clear: 'both' },
  '& > fieldset > button': { marginTop: 8 },
  '& > fieldset > p': { margin: 0 },
  '@container (min-width: 410px)': {
    '& > fieldset > legend': { width: '6.25rem', marginBottom: 0 },
    '& > fieldset > legend + *': { clear: 'none' },
    '& > fieldset > :not(legend)': { marginInlineStart: '6.25rem' },
    // A day off: its line and "Add hours" side by side, the name in line with them.
    '& > fieldset:has(> p) > legend': { paddingTop: 8 },
    '& > fieldset > p': { float: 'left', marginInline: '0 12px', paddingTop: 7 },
    '& > fieldset > p + button': { marginTop: 0, marginInlineStart: 0 },
  },
}));

export function WeekEditor(props: { name: string; defaultValue: readonly WeekPatternIn[] }) {
  const { t, tag } = useI18n();
  const [patterns, setPatterns] = useState<Pattern[]>(() =>
    baseFirst(props.defaultValue.length > 0 ? props.defaultValue : [OFFICE_WEEK]).map(patternOf),
  );

  const change = (id: number, update: (pattern: Pattern) => Pattern) =>
    setPatterns((current) => current.map((pattern) => (pattern.id === id ? update(pattern) : pattern)));
  const changeDay = (id: number, day: Day, update: (hours: Interval[]) => Interval[]) =>
    change(id, (pattern) => ({ ...pattern, days: { ...pattern.days, [day]: update(pattern.days[day]) } }));

  return (
    <div className="week-editor">
      {patterns.map((pattern, index) => {
        const at = `${props.name}.${index}`;
        return (
          <PatternFrame key={pattern.id}>
            <legend>{index === 0 ? t('app.calendars.always') : t('app.calendars.fromDate')}</legend>
            <input type="hidden" name={`${at}.pattern`} value="1" />
            {index > 0 && (
              <DayField
                name={`${at}.from`}
                label={t('app.calendars.from')}
                required
                value={pattern.from}
                onChange={(value) => {
                  change(pattern.id, (item) => ({ ...item, from: value }));
                }}
              />
            )}
            <DayList>
              {DAYS.map((day, dayIndex) => (
                <FieldGroup key={day} name={`${at}.days.${day}`} legend={dayName(tag, dayIndex)}>
                  {pattern.days[day].length === 0 && (
                    <Typography component="p" variant="body2" sx={{ color: 'text.secondary' }}>
                      {t('app.calendars.dayOff')}
                    </Typography>
                  )}
                  {pattern.days[day].map((interval, position) => (
                    <Line key={interval.id}>
                      <TimeField
                        name={`${at}.days.${day}.${position}.start`}
                        label={t('app.calendars.start')}
                        required
                        value={interval.start}
                        onChange={(value) => {
                          changeDay(pattern.id, day, (hours) =>
                            hours.map((item) => (item.id === interval.id ? { ...item, start: value } : item)),
                          );
                        }}
                      />
                      <TimeField
                        name={`${at}.days.${day}.${position}.end`}
                        label={t('app.calendars.end')}
                        required
                        value={interval.end}
                        onChange={(value) => {
                          changeDay(pattern.id, day, (hours) =>
                            hours.map((item) => (item.id === interval.id ? { ...item, end: value } : item)),
                          );
                        }}
                      />
                      <RemoveHours
                        onClick={() =>
                          changeDay(pattern.id, day, (hours) => hours.filter((item) => item.id !== interval.id))
                        }
                      />
                    </Line>
                  ))}
                  <Button
                    onClick={() => changeDay(pattern.id, day, (hours) => [...hours, { id: fresh(), ...NINE_TO_FIVE }])}
                  >
                    {t('app.calendars.addHours')}
                  </Button>
                </FieldGroup>
              ))}
            </DayList>
            <Actions>
              <Button
                sx={{ whiteSpace: 'normal' }} // its German words are wider than the narrowest phone
                onClick={() =>
                  change(pattern.id, (item) => {
                    const days = { ...item.days };
                    for (const day of ['tue', 'wed', 'thu', 'fri'] as const) {
                      days[day] = item.days.mon.map((interval) => ({ ...interval, id: fresh() }));
                    }
                    return { ...item, days };
                  })
                }
              >
                {t('app.calendars.copyMonday')}
              </Button>
              {index > 0 && (
                <Button onClick={() => setPatterns((current) => current.filter((item) => item.id !== pattern.id))}>
                  {t('app.calendars.removePattern')}
                </Button>
              )}
            </Actions>
          </PatternFrame>
        );
      })}
      <Button
        sx={{ whiteSpace: 'normal' }} // as above
        onClick={() => setPatterns((current) => [...current, patternOf({ from: null, days: OFFICE_WEEK.days })])}
      >
        {t('app.calendars.addPattern')}
      </Button>
    </div>
  );
}
