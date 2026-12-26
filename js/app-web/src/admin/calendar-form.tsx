/**
 * A calendar's form: name, description, parent (none, or another calendar,
 * never itself), time zone (required without a parent, else it may inherit the parent's), and its working weeks in one
 * of three ways: its own patterns, the parent's (with a parent), or around the clock (without one); the last two send
 * `weeks: []`. A new calendar without a parent starts with its own weeks, Monday to Friday 9 to 5, in the browser's
 * time zone; picking a parent for it switches to the parent's weeks and zone. A saved calendar's form sends only the
 * parts that changed, and starts again from the server's answer. Where there is room, the public holidays and the
 * exceptions stand beside the rest.
 */
import Box from '@mui/material/Box';
import { useState } from 'react';
import type { CalendarIn, CalendarOut, CalendarPatch } from '../api/types';
import { useI18n } from '../i18n/provider';
import { Field, FieldGroup, SelectField, TextAreaField } from '../ui/field';
import { Form } from '../ui/form';
import { FormColumns, FormPart, LongForm } from '../ui/form-columns';
import { ChoiceLine, ChoiceList } from './choices';
import { ExceptionsEditor, exceptionsOf, normalExceptions } from './exceptions-editor';
import { HolidaysEditor, holidaysOf, normalHolidays } from './holidays-editor';
import { TimeZoneField } from './time-zone';
import { normalWeeks, WeekEditor, weeksOf } from './week-editor';

export type WeeksMode = 'own' | 'inherit' | 'always';

function text(data: FormData, name: string): string {
  return String(data.get(name) ?? '').trim();
}

/** The calendar the form holds, as `POST /v1/calendars` takes it. */
export function calendarOf(data: FormData): CalendarIn {
  const mode = text(data, 'weeks_mode') as WeeksMode;
  return {
    name: text(data, 'name'),
    description: text(data, 'description') || null,
    parent_id: text(data, 'parent_id') || null,
    time_zone: text(data, 'time_zone') || null,
    weeks: mode === 'own' ? weeksOf(data, 'weeks') : [],
    holidays: holidaysOf(data),
    exceptions: exceptionsOf(data),
  };
}

/** What changed between `stored` and `body`: the parts a PATCH sends. */
export function calendarChanges(stored: CalendarOut, body: CalendarIn): CalendarPatch {
  const changes: CalendarPatch = {};
  if (body.name !== stored.name) changes.name = body.name;
  if ((body.description ?? null) !== stored.description) changes.description = body.description ?? null;
  if ((body.parent_id ?? null) !== stored.parent_id) changes.parent_id = body.parent_id ?? null;
  if ((body.time_zone ?? null) !== stored.time_zone) changes.time_zone = body.time_zone ?? null;
  const weeks = body.weeks ?? [];
  if (JSON.stringify(normalWeeks(weeks)) !== JSON.stringify(normalWeeks(stored.weeks))) changes.weeks = weeks;
  const holidays = body.holidays ?? [];
  if (JSON.stringify(normalHolidays(holidays)) !== JSON.stringify(normalHolidays(stored.holidays))) {
    changes.holidays = holidays;
  }
  const exceptions = body.exceptions ?? [];
  if (JSON.stringify(normalExceptions(exceptions)) !== JSON.stringify(normalExceptions(stored.exceptions))) {
    changes.exceptions = exceptions;
  }
  return changes;
}

function modeOf(calendar: CalendarOut | undefined): WeeksMode {
  if (!calendar || calendar.weeks.length > 0) return 'own';
  return calendar.parent_id ? 'inherit' : 'always';
}

export function CalendarForm(props: {
  calendar?: CalendarOut;
  calendars: readonly CalendarOut[];
  submit: string;
  /** Sends the body (the whole calendar for a new one; what changed for a saved one) and gives the server's answer. */
  onSave(body: CalendarIn | CalendarPatch): Promise<CalendarOut>;
}) {
  const [base, setBase] = useState(props.calendar);
  const [round, setRound] = useState(0);
  return (
    <CalendarFields
      key={round}
      calendar={base}
      calendars={props.calendars}
      submit={props.submit}
      onSave={async (body) => {
        const answer = await props.onSave(body);
        if (base) {
          setBase(answer);
          setRound((value) => value + 1);
        }
        return answer;
      }}
    />
  );
}

function CalendarFields(props: {
  calendar?: CalendarOut;
  calendars: readonly CalendarOut[];
  submit: string;
  onSave(body: CalendarIn | CalendarPatch): Promise<CalendarOut>;
}) {
  const { t } = useI18n();
  const { calendar } = props;
  const [parent, setParent] = useState(calendar?.parent_id ?? '');
  const [mode, setMode] = useState<WeeksMode>(modeOf(calendar));
  const others = props.calendars.filter((item) => item.id !== calendar?.id);
  const parentOptions = [
    { value: '', label: t('app.calendars.none') },
    ...others.map((item) => ({ value: item.id, label: item.name })),
    ...(calendar?.parent_id && !others.some((item) => item.id === calendar.parent_id)
      ? [{ value: calendar.parent_id, label: t('app.calendars.gone') }]
      : []),
  ];
  const modes: WeeksMode[] = parent ? ['own', 'inherit'] : ['own', 'always'];

  const pickParent = (value: string) => {
    setParent(value);
    if (value && (!calendar || mode === 'always')) setMode('inherit');
    if (!value && mode === 'inherit') setMode('own');
  };

  const save = async (data: FormData) => {
    const body = calendarOf(data);
    await props.onSave(calendar ? calendarChanges(calendar, body) : body);
  };

  // The time zone: a saved calendar's own (none: inherited), else the browser's, or the parent's once it has one.
  const zone = calendar ? calendar.time_zone : null;

  return (
    <LongForm>
      <Form onSubmit={save} submit={props.submit}>
        <FormColumns>
          <FormPart>
            <Field
              name="name"
              label={t('app.calendars.name')}
              required
              autoComplete="off"
              defaultValue={calendar?.name}
            />
            <TextAreaField
              name="description"
              label={t('app.calendars.description')}
              rows={2}
              defaultValue={calendar?.description ?? ''}
            />
            <SelectField
              name="parent_id"
              label={t('app.calendars.parent')}
              hint={t('app.calendars.parentHint')}
              options={parentOptions}
              value={parent}
              onChange={pickParent}
            />
            <TimeZoneField
              key={parent ? 'inherit' : 'own'}
              name="time_zone"
              label={t('app.calendars.timeZone')}
              inherit={parent ? t('app.calendars.inheritZone') : undefined}
              defaultValue={parent ? zone : (zone ?? undefined)}
            />
            <FieldGroup name="weeks" legend={t('app.calendars.weeks')}>
              <ChoiceList role="radiogroup" aria-label={t('app.calendars.weeks')}>
                {modes.map((item) => (
                  <ChoiceLine
                    key={item}
                    kind="radio"
                    name="weeks_mode"
                    value={item}
                    label={t(`app.calendars.mode.${item}`)}
                    checked={mode === item}
                    onChange={() => setMode(item)}
                  />
                ))}
              </ChoiceList>
              <Box hidden={mode !== 'own'} sx={{ mt: 1.5 }}>
                <WeekEditor name="weeks" defaultValue={calendar?.weeks ?? []} />
              </Box>
            </FieldGroup>
          </FormPart>
          <FormPart>
            <HolidaysEditor defaultValue={calendar?.holidays ?? []} />
            <ExceptionsEditor defaultValue={calendar?.exceptions ?? []} />
          </FormPart>
        </FormColumns>
      </Form>
    </LongForm>
  );
}
