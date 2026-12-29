/**
 * A day, a time, or both, as fields of a `Form`: MUI's pickers with a mouse, the system's own inputs with a finger.
 *
 * Their value is ISO text (`2027-03-04`, `09:30`, `2027-03-04T09:30`), a day and a clock's time that belong to no zone:
 * the pickers count in UTC, so an hour the browser's own zone skips stays what it is. While a day is half typed, or is
 * none (31.02.), the value is '' and the form stays here: the field says how a day is written. The page isn't told of
 * it: one that has a day of its own for none would put that in while the person types.
 */

import OutlinedInput from '@mui/material/OutlinedInput';
import { AdapterDayjs } from '@mui/x-date-pickers/AdapterDayjs';
import { DesktopDatePicker } from '@mui/x-date-pickers/DesktopDatePicker';
import { DesktopDateTimePicker } from '@mui/x-date-pickers/DesktopDateTimePicker';
import { DesktopTimePicker } from '@mui/x-date-pickers/DesktopTimePicker';
import { usePickerTranslations } from '@mui/x-date-pickers/hooks';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { PickerDay, type PickerDayProps } from '@mui/x-date-pickers/PickerDay';
import dayjs, { type Dayjs } from 'dayjs';
import utc from 'dayjs/plugin/utc';
import {
  type FocusEvent,
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { todayIn } from '../admin/zoned';
import { useI18n } from '../i18n/provider';
import { dayFormat, fieldLocale, pickerLocale, timeFormat } from './day-format';
import { type FieldParts, FieldShell, useFieldParts } from './field-shell';
import { FLOATING } from './floating';
import { firstControl } from './focus';
import { type FieldCheck, useFormState } from './form';
import { afterPress, useTouch } from './pointer';

dayjs.extend(utc);

export interface DayFieldProps {
  name: string;
  label: string;
  hint?: string;
  /** ISO text; '' for none. */
  value?: string;
  defaultValue?: string;
  /** The first and the last that make sense: the others are grey in the calendar, and still the server's to refuse. */
  min?: string;
  max?: string;
  required?: boolean;
  disabled?: boolean;
  className?: string;
  /** An error of the page's own, shown as a refusal's is. */
  error?: string | undefined;
  /** For an error a day and its time share: its text's id, the same for both, which one of the two shows. */
  errorId?: string;
  showError?: boolean;
  /** A whole day or time as ISO text, or '' once it's emptied; nothing while one is half typed, or is none (31.02.). */
  onChange?(value: string): void;
}

export interface TimeFieldProps extends DayFieldProps {
  /** The minutes between two times offered; any other can be typed. */
  step?: number;
}

type Kind = 'day' | 'time' | 'both';

const ISO: Record<Kind, string> = { day: 'YYYY-MM-DD', time: 'HH:mm', both: 'YYYY-MM-DDTHH:mm' };
const TYPE: Record<Kind, string> = { day: 'date', time: 'time', both: 'datetime-local' };
/** The day a time alone is counted on: any without surprises. */
const SOME_DAY = '2000-01-01';

const valid = (value: Dayjs) => (value.isValid() ? value : null);

function read(kind: Kind, iso: string): Dayjs | null {
  if (iso === '') return null;
  if (kind === 'time') return valid(dayjs.utc(`${SOME_DAY}T${iso}`));
  // JavaScript reads the years 0 to 99 as 1900 to 1999.
  return valid(dayjs.utc(iso).year(Number(iso.slice(0, 4))));
}

/** A year before 1000 is one that isn't typed to its end ("20" on the way to 2027). */
function whole(kind: Kind, iso: string): string {
  return kind !== 'time' && iso < '1000' ? '' : iso;
}

function write(kind: Kind, value: Dayjs | null): string {
  return value?.isValid() ? whole(kind, value.format(ISO[kind])) : '';
}

export function DayField(props: DayFieldProps) {
  return <IsoField {...props} kind="day" />;
}

export function TimeField(props: TimeFieldProps) {
  return <IsoField {...props} kind="time" />;
}

export function DayTimeField(props: TimeFieldProps) {
  return <IsoField {...props} kind="both" />;
}

/**
 * The pickers' language and their week. Around each field, not around the app: the pickers come with the first page that
 * has a day to enter, and the page to sign in has none.
 */
function IsoField(props: TimeFieldProps & { kind: Kind }) {
  const { language, tag } = useI18n();
  return (
    <LocalizationProvider
      dateAdapter={AdapterDayjs}
      adapterLocale={pickerLocale(language, fieldLocale(tag, navigator.languages))}
    >
      <IsoControl {...props} />
    </LocalizationProvider>
  );
}

function IsoControl(props: TimeFieldProps & { kind: Kind }) {
  const { kind, name, required = false, disabled = false } = props;
  const { t, tag } = useI18n();
  const words = usePickerTranslations();
  const locale = fieldLocale(tag, navigator.languages);
  const { guard } = useFormState();
  const touch = useTouch();
  const [iso, setIso] = useState(props.value ?? props.defaultValue ?? '');
  // The page's value counts when the page changes it, not while it only hasn't caught up with what is being typed.
  const [given, setGiven] = useState(props.value);
  // What the page last heard, or said itself.
  const [heard, setHeard] = useState(iso);
  if (props.value !== given) {
    setGiven(props.value);
    // It has only caught up with what it heard: what has been typed since stays.
    if (props.value !== undefined && props.value !== heard) {
      setIso(props.value);
      setHeard(props.value);
    }
  }
  // The same for two keys that come before the next drawing. Never written while drawing: React may begin that anew.
  const told = useRef(heard);
  // After each drawing: what it heard may be back at what it was, with another day told in between.
  useLayoutEffect(() => {
    told.current = heard;
  });
  const hears = (next: string) => {
    told.current = next;
    setHeard(next);
  };
  const [wrong, setWrong] = useState(false);
  const tell = (next: string) => {
    if (next === told.current) return;
    hears(next);
    props.onChange?.(next);
  };
  const change = (next: string, cleared = false) => {
    setIso(next);
    if (next === '' && !cleared) return;
    setWrong(false);
    tell(next);
  };

  // The control with what was typed: MUI's own hidden one, whose text isn't empty as soon as one part is there, or the
  // system's.
  const typed = useRef<HTMLInputElement>(null);
  const begun = () => {
    const control = typed.current;
    return control !== null && (control.value !== '' || (control.validity?.badInput ?? false));
  };
  // Emptied, or only without one of its parts? The picker says "none" for both: what is left in the control tells. Asked
  // after each drawing, and before and after each key: a page that sends its own state must not send the day it held.
  const emptied = () => {
    if (iso === '' && typed.current && !begun()) tell('');
  };
  useEffect(emptied);
  /** Left empty while the page has a day of its own for none: that one shows again. */
  const follow = (): boolean => {
    if (disabled || iso !== '' || !props.value) return false;
    setIso(props.value);
    hears(props.value);
    return true;
  };
  const check = useRef<FieldCheck>(() => true);
  check.current = () => {
    const unfinished = !disabled && iso === '' && begun();
    setWrong(unfinished);
    return !unfinished && !follow();
  };
  useEffect(() => guard(() => check.current()), [guard]);

  const day = dayFormat(locale)
    .replace('YYYY', words.fieldYearPlaceholder({ digitAmount: 4, format: 'YYYY' }))
    .replace('MM', words.fieldMonthPlaceholder({ contentType: 'digit', format: 'MM' }))
    .replace('DD', words.fieldDayPlaceholder({ format: 'DD' }));
  const time = timeFormat(locale)
    .replace(/HH|hh/, words.fieldHoursPlaceholder({ format: 'HH' }))
    .replace('mm', words.fieldMinutesPlaceholder({ format: 'mm' }))
    .replace('A', words.fieldMeridiemPlaceholder({ format: 'A' }));
  const written = { day, time, both: `${day} ${time}` }[kind];
  const own = wrong
    ? t(kind === 'time' ? 'app.field.timeInvalid' : 'app.field.dayInvalid', { format: written })
    : undefined;
  // What is wrong with what was typed here is always said here.
  const parts = useFieldParts(name, props.hint, own ?? props.error, own ? undefined : props.errorId);
  const errorElsewhere = props.showError === false && own === undefined;

  const left = (event: FocusEvent<HTMLDivElement>) => {
    if (event.currentTarget.contains(event.relatedTarget)) return;
    emptied();
    afterPress(() => check.current());
  };

  const common = { kind, iso, onIso: change, typed, parts, locale, errorElsewhere };
  return touch ? (
    <FieldShell
      {...{ name, parts, disabled, required, errorElsewhere }}
      label={props.label}
      className={props.className}
      onBlur={left}
      onKeyDown={emptied}
      onKeyUp={emptied}
    >
      <SystemInput {...props} {...common} />
    </FieldShell>
  ) : (
    // The last part a person deletes redraws the picker alone: the key says it.
    <Picker {...props} {...common} onLeft={left} onKey={emptied} />
  );
}

interface ControlProps extends TimeFieldProps {
  kind: Kind;
  iso: string;
  /** `cleared`: '' because it was emptied, not half typed. */
  onIso(value: string, cleared?: boolean): void;
  typed: RefObject<HTMLInputElement | null>;
  parts: FieldParts;
  locale: string;
  errorElsewhere: boolean;
}

/** What a control shows for `iso`, kept while only the person changes it: `raw` may be on its way to a value. */
function useShown<T>(iso: string, start: (iso: string) => T): [T, (raw: T, iso: string) => void] {
  const [shown, setShown] = useState(() => ({ raw: start(iso), iso }));
  if (shown.iso !== iso) {
    const next = { raw: start(iso), iso };
    setShown(next);
    return [next.raw, (raw, now) => setShown({ raw, iso: now })];
  }
  return [shown.raw, (raw, now) => setShown({ raw, iso: now })];
}

function SystemInput(props: ControlProps) {
  const { kind, iso, parts } = props;
  const [text, setText] = useShown(iso, (value) => value);
  return (
    <OutlinedInput
      id={parts.id}
      name={props.name}
      type={TYPE[kind]}
      value={text}
      onChange={(event) => {
        const next = whole(kind, event.target.value);
        setText(event.target.value, next);
        props.onIso(next, event.target.value === '' && !(event.target.validity?.badInput ?? false));
      }}
      inputRef={props.typed}
      slotProps={{
        input: {
          min: props.min,
          max: props.max,
          step: props.step === undefined ? undefined : props.step * 60,
          'aria-invalid': parts.error ? true : undefined,
          'aria-describedby': parts.described,
        },
      }}
    />
  );
}

/** A day of the calendar; today is the page's zone's, not the one the pickers count in. */
function Day(props: PickerDayProps) {
  const { zone } = useI18n();
  const today = props.day.format(ISO.day) === todayIn(zone);
  return <PickerDay {...props} today={today} aria-current={today ? 'date' : undefined} />;
}

function Picker(props: ControlProps & { onLeft(event: FocusEvent<HTMLDivElement>): void; onKey(): void }) {
  const { kind, iso, parts, locale, disabled = false, required = false } = props;
  const { t, zone } = useI18n();
  const shell = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useShown(iso, (value) => read(kind, value));
  const change = (value: Dayjs | null) => {
    const next = write(kind, value);
    setShown(value, next);
    props.onIso(next);
  };
  // MUI notes the part being typed until its next effects, to keep it while the day isn't one ("2" of 2027). The
  // effects of a drawing just before (an answer came in) would wipe that note between the key and the picker's drawing:
  // the whole field went blank, which is "emptied" to the page. Drawn now, before MUI hears of the key or the paste,
  // they are over.
  const [, draw] = useReducer((round: number) => round + 1, 0);
  const settle = () => flushSync(draw);
  const keys = (event: KeyboardEvent) => {
    props.onKey();
    if (event.key !== 'Escape' || !open) return;
    // The picker closes, not the dialog it stands in.
    event.stopPropagation();
    setOpen(false);
  };
  const requiredId = `${parts.id}-required`;
  const described = [parts.described, required ? requiredId : null].filter(Boolean).join(' ') || undefined;
  const today = dayjs.utc(todayIn(zone));
  const limits = { min: read(kind, props.min ?? '') ?? undefined, max: read(kind, props.max ?? '') ?? undefined };
  const minutes = Math.min(Math.max(props.step ?? 15, 5), 60);
  const shared = {
    value: shown,
    onChange: change,
    open,
    onOpen: () => setOpen(true),
    onClose: () => setOpen(false),
    disabled,
    timezone: 'UTC',
    slotProps: {
      popper: { ...FLOATING },
      openPickerButton: { 'aria-describedby': parts.labelId, size: 'small' as const },
      textField: {
        fullWidth: true,
        // Given, so the picker's own opinion of a day that is still being typed isn't shown.
        error: Boolean(parts.error),
        inputRef: props.typed,
        slotProps: { input: { 'aria-labelledby': parts.labelId, 'aria-describedby': described } },
      },
      // In the press itself: nothing else says that half a day was cleared, and the next one may send the form.
      field: { clearable: !required, onClear: () => props.onIso('', true) },
    },
  };
  const times = {
    ampm: timeFormat(locale).includes('A'),
    timeSteps: { minutes },
    // From half an hour on, one list of times; finer ones have a list of hours and one of minutes.
    thresholdToRenderTimeInASingleColumn: 48,
  };
  return (
    <FieldShell
      ref={shell}
      name={props.name}
      label={props.label}
      parts={parts}
      errorElsewhere={props.errorElsewhere}
      disabled={disabled}
      className={props.className}
      onLabel={() => shell.current && firstControl(shell.current)?.focus()}
      onKeyDownCapture={settle}
      onInputCapture={settle}
      onPasteCapture={settle}
      onKeyDown={keys}
      onKeyUp={props.onKey}
      // While it's open the focus is in the calendar, which stands elsewhere in the page.
      onBlur={open ? undefined : props.onLeft}
    >
      {kind === 'day' && (
        <DesktopDatePicker
          {...shared}
          format={dayFormat(locale)}
          {...(limits.min ? { minDate: limits.min } : {})}
          {...(limits.max ? { maxDate: limits.max } : {})}
          referenceDate={today}
          displayWeekNumber
          slots={{ day: Day }}
        />
      )}
      {kind === 'time' && (
        <DesktopTimePicker
          {...shared}
          {...times}
          format={timeFormat(locale)}
          {...(limits.min ? { minTime: limits.min } : {})}
          {...(limits.max ? { maxTime: limits.max } : {})}
          referenceDate={dayjs.utc(SOME_DAY)}
        />
      )}
      {kind === 'both' && (
        <DesktopDateTimePicker
          {...shared}
          {...times}
          format={`${dayFormat(locale)} ${timeFormat(locale)}`}
          {...(limits.min ? { minDateTime: limits.min } : {})}
          {...(limits.max ? { maxDateTime: limits.max } : {})}
          referenceDate={today}
          displayWeekNumber
          slots={{ day: Day }}
        />
      )}
      {/* The picker's own input holds the written form: what is sent is this one. */}
      <input type="hidden" name={props.name} value={iso} disabled={disabled} />
      {required && (
        <span id={requiredId} className="visually-hidden">
          {t('ui.form.required')}
        </span>
      )}
    </FieldShell>
  );
}
