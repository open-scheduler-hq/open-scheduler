/**
 * A plan's marked periods, such as a trade fair or a site that is closed (M12 spec §4.4): drawn behind the chart's
 * bars, and said in a line over the list. They move no task. One dialog lists them, and adds, changes and deletes them
 * in its own frame. Each is one change of the plan that one undo takes back, so deleting asks nothing.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import type { GanttPeriod } from '@open-scheduler/elements/gantt';
import { type Ref, useEffect, useRef, useState } from 'react';
import { formProblem } from '../../admin/refusal';
import { useI18n } from '../../i18n/provider';
import { TOUCH } from '../../theme/theme';
import { Actions } from '../../ui/actions';
import { Swatch } from '../../ui/coloured';
import { Field } from '../../ui/field';
import { useFormState } from '../../ui/form';
import { FormDialog } from '../../ui/form-dialog';
import { Notice } from '../../ui/notice';
import { newId, type Operation, type Period } from './data';
import { Done, type Said } from './done';
import { type Late, TakeLate, useOpen } from './late';
import type { NotSaved, PlanState, PlanStore, Result } from './plan-store';
import { DateField, forForm, Kept, orKept, PAIR, ReadOnlyNow } from './task-dialog';
import { addDays, fieldOf, type Setting, sentAs } from './task-form';
import { periodDates, type Words } from './words';

/**
 * What the chart draws a period in that has no color of its own: `--osg-period` in the element's gantt.css. A color
 * field always holds a color: it shows the first of them then.
 */
const CHARTS_OWN = ['#546e7a', '#90a4ae'] as const;

/** As the chart takes them. */
export const drawnPeriods = (periods: readonly Period[]): GanttPeriod[] =>
  periods.map(({ id, name, color, start, end }) => ({ id, name, color, start, end }));

/** As many stand in the line over the list; more are a press away. */
const IN_LINE = 12;

/** Over the list, which draws none: what is marked and when, however far from the plan. */
export function PeriodsLine(props: {
  words: Words;
  periods: readonly Period[];
  /** Opens their dialog, for those who may change them. */
  onEdit?: (() => void) | undefined;
}) {
  const { words, periods } = props;
  const { t } = words;
  const [all, setAll] = useState(false);
  if (periods.length === 0) return null;
  const shown = all || periods.length <= IN_LINE ? periods : periods.slice(0, IN_LINE);
  /** The line stays a line: as high as the text, and for a finger over the lines around it. */
  const inText = {
    ...{ py: 0, px: 0.5, minWidth: 0, minHeight: 0, verticalAlign: 'baseline', lineHeight: 'inherit' },
    [TOUCH]: { minHeight: 44, my: '-12px' },
    ml: -0.5, // its words begin where the line does, should it begin one
  } as const;
  const edit = props.onEdit && (
    <>
      {' '}
      <Button
        variant="text"
        aria-haspopup="dialog"
        aria-label={t('app.gantt.periods.editAll')}
        onClick={props.onEdit}
        sx={inText}
      >
        {t('app.gantt.plans.edit')}
      </Button>
    </>
  );
  const more = shown.length < periods.length;
  return (
    <Typography
      variant="body2"
      data-periods=""
      sx={{ mb: 1.5, color: 'text.secondary', overflowWrap: 'anywhere', maxWidth: '71rem' }}
    >
      {t('gantt.periods')}:{' '}
      {shown.map((period, n) => (
        <span key={period.id}>
          {n > 0 && ' · '}
          {period.name}{' '}
          {/* The button stays with the last one: alone on a line, it would say nothing of what it edits. */}
          <Box component="span" sx={{ whiteSpace: 'nowrap' }}>
            {periodDates(words, period)}
            {!more && n === shown.length - 1 && edit}
          </Box>
        </span>
      ))}
      {more && (
        <Box component="span" sx={{ whiteSpace: 'nowrap' }}>
          {' '}
          <Button variant="text" onClick={() => setAll(true)} sx={inText}>
            {t('app.gantt.template.showAll', { count: periods.length })}
          </Button>
          {edit}
        </Box>
      )}
    </Typography>
  );
}

interface Editing {
  /** The period as the reader began with it; null for a new one. */
  was: Period | null;
  /** What they changed in the form. The other fields show the period as it is now, whoever changes it meanwhile. */
  typed: Partial<Fields>;
  /** That of a period that is added: sent again after a refusal, it is still the one. */
  fresh: string;
}

interface Fields {
  name: string;
  /** Null: the chart's own. */
  color: string | null;
  start: string;
  end: string;
}

const FIELDS = ['name', 'color', 'start', 'end'] as const;

/** In the place of a period's id: "Add a period" has the focus then. */
const ADD = '';

export function PeriodsDialog(props: {
  store: PlanStore;
  state: PlanState;
  words: Words;
  /** Whether the reader may still change the plan: the dialog stays when they no longer may, with what they typed. */
  edits: boolean;
  onClose(): void;
  /** What was done last, once the dialog has gone. */
  onSaid(said: Said): void;
  /** A change that was refused after the dialog had let go of it. */
  onLate(name: string, result: NotSaved): void;
}) {
  const { store, state, words, edits } = props;
  const { t, unit, zone } = words;
  const { translator } = useI18n();
  const { periods } = state;
  const [editing, setEditing] = useState<Editing | null>(null);
  const shown = useRef(editing);
  shown.current = editing;
  /** The server says that somebody deleted it, before the page has heard. */
  const [gone, setGone] = useState(false);
  const [said, setSaid] = useState<Said | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  /** Sent and not yet answered: only to read meanwhile. */
  const [kept, setKept] = useState(false);
  const [late, setLate] = useState<Late | null>(null);
  /** Where the focus goes once the list is back, or a row has gone. */
  const [focus, setFocus] = useState<{ to: string } | null>(null);
  const rows = useRef<HTMLUListElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!focus || editing) return;
    const row = rows.current?.querySelector(`[data-period="${CSS.escape(focus.to)}"] button`);
    (row instanceof HTMLElement ? row : add.current)?.focus();
  }, [focus, editing]);
  const sending = useRef(false);
  const open = useOpen();
  const setting: Setting = { unit, zone, direction: 'forward' };

  /** The period whose form is open, as the page knew it last. */
  const known = useRef<Period | null>(null);
  const edit = (was: Period | null) => {
    setGone(false);
    known.current = was;
    setEditing({ was, typed: {}, fresh: newId() });
  };
  const typing = (typed: Partial<Fields>) =>
    setEditing((before) => before && { ...before, typed: { ...before.typed, ...typed } });
  const back = (to: string) => {
    setEditing(null);
    setLate(null);
    setFocus({ to });
  };
  const leave = () => {
    if (said) props.onSaid(said);
    props.onClose();
  };

  /** Sends a change; `take` has its answer while the dialog is open, and the page after that. */
  const send = async (request: Promise<Result>, name: string, done: Said, take: (result: Result) => void) => {
    setSaid(null);
    setRefused(null);
    const result = await orKept(store, request, (later) => {
      if (open.current) {
        setKept(false);
        take(later);
      } else if (!later.ok) props.onLate(name, later);
      else props.onSaid(done);
    });
    if (result === 'kept') setKept(true);
    return result;
  };

  /** The answer to what was done in the list, or in a form that has gone since. */
  const listed = (result: Result, name: string, done: Said, to: string) => {
    if (result.ok) {
      const notes = done.undo ? [] : result.notes.map(({ code, params }) => translator.t(code, params));
      setSaid({ ...done, text: [done.text, ...notes].join(' ') });
      setFocus({ to });
      return;
    }
    store.check();
    if (!result.problem) return;
    const problem = translator.formatProblem(result.problem);
    setRefused(t('app.gantt.dialog.lateRefused', { name, problem }));
  };
  const act = async (request: () => Promise<Result>, name: string, done: Said, to: string) => {
    if (sending.current) return;
    sending.current = true;
    const take = (result: Result) => listed(result, name, done, to);
    const result = await send(request(), name, done, take);
    sending.current = false;
    if (result !== 'kept') take(result);
  };
  const remove = (period: Period) => {
    const at = periods.findIndex(({ id }) => id === period.id);
    const beside = periods[at + 1] ?? periods[at - 1];
    const done = { text: t('app.gantt.periods.deleted', { name: period.name }), undo: true };
    act(() => store.send([{ op: 'period.delete', id: period.id }]), period.name, done, beside?.id ?? ADD);
  };
  const takeBack = () =>
    act(() => store.undo(), t('app.gantt.plan.undo'), { text: t('app.gantt.plan.undone'), undo: false }, ADD);

  const was = editing?.was ?? null;
  const there = was && periods.find(({ id }) => id === was.id);
  if (there) known.current = there;
  const lost = was !== null && (gone || !there);
  const day = unit === 'day';
  const fieldsOf = (period: Period | null): Fields => ({
    name: period?.name ?? '',
    color: period?.color ?? null,
    start: fieldOf(setting, period?.start ?? null),
    end: fieldOf(setting, (day ? period?.last_day : period?.end) ?? null),
  });
  const now = fieldsOf(known.current);
  const shownNow: Fields = { ...now, ...editing?.typed };
  const begun = fieldsOf(was);
  const theirs = was !== null && !lost && FIELDS.some((name) => begun[name] !== now[name]);
  const off = kept || !edits;

  const submit = async (form: FormData) => {
    if (late) return late();
    if (!editing) return false;
    const read = (name: string) => String(form.get(name) ?? '');
    const { color } = shownNow;
    const typed: Fields = { name: read('name').trim(), color, start: read('start'), end: read('end') };
    const needed = `app.gantt.periods.needed.${unit}`;
    const missing = [
      ...(typed.name ? [] : [{ path: ['name'], code: 'app.gantt.plan.form.nameNeeded' }]),
      ...(typed.start ? [] : [{ path: ['start'], code: needed }]),
      ...(typed.end ? [] : [{ path: ['end'], code: needed }]),
    ];
    if (missing.length > 0) throw formProblem(missing);
    const all = {
      name: typed.name,
      color,
      start: sentAs(setting, typed.start),
      // People say the last day; the end is the day after it.
      end: day ? addDays(typed.end, 1) : sentAs(setting, typed.end),
    };
    const changed = FIELDS.filter((name) => typed[name] !== now[name]);
    const id = was && !lost ? was.id : editing.fresh;
    if (was && !lost && changed.length === 0) {
      back(id);
      return false;
    }
    const operation: Operation =
      was && !lost
        ? { op: 'period.change', id, ...Object.fromEntries(changed.map((name) => [name, all[name]])) }
        : { op: 'period.add', id, ...all };
    const done = {
      text: t(operation.op === 'period.add' ? 'app.gantt.periods.added' : 'app.gantt.periods.changed', {
        name: typed.name,
      }),
      undo: true,
    };
    const answered = (result: Result) => {
      setLate(null);
      if (result.ok) {
        listed(result, typed.name, done, id);
        back(id);
        return false;
      }
      if (result.faults.some(({ code }) => code === 'products.gantt_period_gone')) {
        setGone(true);
        store.check();
        return false;
      }
      const problem = forForm(result, (_, field) => field);
      if (problem) throw problem;
      return false;
    };
    const result = await send(store.send([operation]), typed.name, done, (later) => {
      if (shown.current?.fresh === editing.fresh) setLate(() => () => answered(later));
      else listed(later, typed.name, done, id);
    });
    return result === 'kept' ? 'stay' : answered(result);
  };

  const list = (
    <>
      {!edits && <ReadOnlyNow words={words} state={state} typed={false} />}
      {kept && <Kept />}
      {said && <Done words={words} state={state} edits={edits} said={said} onUndo={takeBack} />}
      {refused && <Notice kind="error">{refused}</Notice>}
      <Periods words={words} periods={periods} off={off} ref={rows} onEdit={edit} onDelete={remove} />
    </>
  );

  return (
    <FormDialog
      title={
        editing ? t(was ? 'app.gantt.periods.edit' : 'app.gantt.periods.add', { name: now.name }) : t('gantt.periods')
      }
      onClose={editing ? () => back(was?.id ?? ADD) : leave}
      submit={off ? null : t(lost ? 'app.gantt.periods.again' : was ? 'app.save' : 'app.gantt.task.addIt')}
      onSubmit={submit}
      instead={!editing && list}
      foot={
        <Actions>
          <Button ref={add} variant="contained" color="primary" disabled={off} onClick={() => edit(null)}>
            {t('app.gantt.periods.add')}
          </Button>
          <Button onClick={leave}>{t('app.close')}</Button>
        </Actions>
      }
    >
      {kept && <Kept />}
      {!edits && <ReadOnlyNow words={words} state={state} typed />}
      {lost && !off && <Notice kind="warning">{t('app.gantt.periods.gone')}</Notice>}
      {theirs && !off && !late && (
        <Notice kind="info" role="status">
          {t('app.gantt.periods.changedMeanwhile')}
        </Notice>
      )}
      <TakeLate late={late} />
      <Field
        name="name"
        label={t('app.gantt.plans.name')}
        required
        autoComplete="off"
        maxLength={200}
        value={shownNow.name}
        onChange={(event) => typing({ name: event.currentTarget.value })}
        disabled={off}
      />
      <ColorField words={words} color={shownNow.color} onColor={(color) => typing({ color })} disabled={off} />
      <Days words={words} start={shownNow.start} end={shownNow.end} onDay={typing} disabled={off} />
    </FormDialog>
  );
}

function Periods(props: {
  words: Words;
  periods: readonly Period[];
  off: boolean;
  ref: Ref<HTMLUListElement>;
  onEdit(period: Period): void;
  onDelete(period: Period): void;
}) {
  const { words, periods, off } = props;
  const { t } = words;
  if (periods.length === 0) return <p>{t('app.gantt.periods.about')}</p>;
  return (
    <Box component="ul" ref={props.ref} sx={{ listStyle: 'none', p: 0, m: 0 }}>
      {periods.map((period) => (
        <Box
          component="li"
          key={period.id}
          data-period={period.id}
          sx={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            columnGap: 1.5,
            rowGap: 0.5,
            py: 1.25,
            '& + &': { borderTop: 1, borderColor: 'divider' },
          }}
        >
          <Swatch color={period.color ?? `light-dark(${CHARTS_OWN.join(', ')})`} />
          <Box data-says="" sx={{ flex: '1 1 12rem', minWidth: 0, overflowWrap: 'anywhere' }}>
            <Box component="span" sx={{ fontWeight: 500 }}>
              {period.name}
            </Box>{' '}
            <Box component="span" sx={{ display: 'block', color: 'text.secondary', fontSize: '0.875rem' }}>
              {periodDates(words, period)}
            </Box>
          </Box>
          <Box sx={{ display: 'flex', gap: 1, ml: 'auto' }}>
            <Button
              size="small"
              disabled={off}
              aria-label={t('app.gantt.periods.edit', { name: period.name })}
              onClick={() => props.onEdit(period)}
            >
              {t('app.gantt.plans.edit')}
            </Button>
            <Button
              size="small"
              disabled={off}
              aria-label={t('app.gantt.periods.delete', { name: period.name })}
              onClick={() => props.onDelete(period)}
            >
              {t('app.gantt.plan.delete')}
            </Button>
          </Box>
        </Box>
      ))}
    </Box>
  );
}

function ColorField(props: {
  words: Words;
  color: string | null;
  onColor(color: string | null): void;
  disabled: boolean;
}) {
  const { color, onColor } = props;
  const { t } = props.words;
  const { edited } = useFormState();
  const field = useRef<HTMLInputElement>(null);
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 1 }}>
      <Box sx={{ width: '8rem' }}>
        <Field
          ref={field}
          name="color"
          type="color"
          label={t('app.gantt.plan.form.color')}
          value={color ?? CHARTS_OWN[0]}
          onChange={(event) => onColor(event.currentTarget.value)}
          disabled={props.disabled}
        />
      </Box>
      {color === null ? (
        <Typography variant="body2" sx={{ color: 'text.secondary', pb: 1.25 }}>
          {t('app.gantt.periods.ownColor')}
        </Typography>
      ) : (
        <Button
          variant="text"
          disabled={props.disabled}
          onClick={() => {
            onColor(null);
            edited();
            field.current?.focus();
          }}
        >
          {t('app.gantt.periods.takeOwnColor')}
        </Button>
      )}
    </Box>
  );
}

/** From and to. What is before the first day is grey in the calendar of the last one. */
function Days(props: {
  words: Words;
  start: string;
  end: string;
  onDay(typed: { start: string } | { end: string }): void;
  disabled: boolean;
}) {
  const { start, onDay } = props;
  const { t, unit, zone } = props.words;
  return (
    <Box sx={PAIR}>
      <DateField
        unit={unit}
        name="start"
        label={t('app.gantt.periods.from')}
        required
        value={start}
        onChange={(day) => onDay({ start: day })}
        disabled={props.disabled}
        {...(unit === 'time' && { hint: t('app.gantt.plan.form.zone', { zone }) })}
      />
      <DateField
        unit={unit}
        name="end"
        label={t('app.gantt.periods.to')}
        required
        value={props.end}
        onChange={(day) => onDay({ end: day })}
        {...(start && { min: start })}
        disabled={props.disabled}
      />
    </Box>
  );
}
