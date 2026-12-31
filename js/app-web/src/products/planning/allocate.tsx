/**
 * Allocating on Resource planning (M10 spec §7.1, §7.2): one person or open role, drawn on the Schedule or chosen in
 * the form, on a project for some days, in hours a day or in percent of their day (a switch; an allocation always
 * stores hours a day), tentative or confirmed, with a note. The amount starts at the chosen project's own default (a
 * whole day without one) and follows the project until the planner types one. As the form changes, the server's dry run
 * says how many hours the project's budget counts (working days of the person's calendar; leave isn't taken off) and
 * what it warns of: over 100%, away, over the budget. The server decides again when it is sent, so a refusal shows as a
 * sentence and doesn't lock the button. Without any project, a planner is led to the form for one.
 *
 * The same form changes an allocation: it opens with what the allocation holds, sends only what was changed, with the
 * version it opened with, and its check is of that change, so the allocation's own time doesn't count against it. An
 * allocation someone else changed meanwhile closes it: the page then reads the plan again and says so.
 *
 * Days are picked and shown in the plan's zone, never the browser's. An allocation of someone without an account, an
 * open role included, is nobody's (`booked_for: null`): left out, it would be the planner's own.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import type { Booking, BookingPatch, Problem, Translator, Warning } from '@open-scheduler/core';
import { useEffect, useRef, useState } from 'react';
import { formProblem } from '../../admin/refusal';
import { allDayOf, dayIn, dayStart, nextDay, todayIn } from '../../admin/zoned';
import { problemOf, unwrap } from '../../api/problems';
import { useI18n, WordsProvider } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { Actions } from '../../ui/actions';
import { ConfirmButton } from '../../ui/confirm-button';
import { DayField } from '../../ui/day-field';
import { CheckboxField, type Choice, Field, FieldGroup, SelectField, TextAreaField } from '../../ui/field';
import { FormDialog, useDialogLeave } from '../../ui/form-dialog';
import { Notice } from '../../ui/notice';
import { Pair } from '../../ui/pair';
import { type BookingIn, type Check, useCheck } from '../parts/use-check';
import { type Away, useAway, warningLines } from './away';
import type { PlanningData, PlanningProject, PlanRow } from './data';
import { type CheckLine, CheckLines } from './parts';
import { ProjectDialog } from './project-form';
import { planningWords } from './words';

type Unit = 'hours' | 'percent';

const UNITS: readonly Unit[] = ['hours', 'percent'];
const DAY = /^[1-9]\d{3}-\d{2}-\d{2}$/;
const MAX_NOTE = 2000;
/** The engine's sentence for a quota gone over: the budget's own line says it instead. */
const NONE: readonly Warning[] = [];
const EXCEEDED = 'quota.exceeded';
/** Only heard, as `.visually-hidden` (page.css) is: a group's legend has no class of the page's. */
const HEARD = { position: 'absolute', width: '1px', height: '1px', m: '-1px', p: 0, clipPath: 'inset(50%)' } as const;

export interface AllocateProps {
  data: PlanningData;
  /** The plan's people and open roles, for the form to choose from. */
  people: readonly PlanRow[];
  /** Whom it's for, when drawn on their row: the form doesn't ask then. */
  person?: PlanRow | undefined;
  /** The project chosen at first; the first one listed without it. */
  project?: string;
  /** The first and the last day (`YYYY-MM-DD`, in the plan's zone), both included; empty: not chosen yet. */
  start: string;
  end: string;
  /** The allocation the form changes; without it, it makes a new one. */
  change?: Pick<ChangeProps, 'booking' | 'removable' | 'onSwap'>;
  /** Read the plan again: a project was made from here, for the allocation to go on with. */
  reload(): void;
  /** Done: what the page says of it, once it has read the plan again. */
  onDone(said: string): void;
  onClose(): void;
}

export interface ChangeProps extends Pick<AllocateProps, 'data' | 'people' | 'reload' | 'onDone' | 'onClose'> {
  /** The allocation as it was when the form opened: one person's or one open role's, and not repeating. */
  booking: Booking;
  /** Whether it may be removed. */
  removable: boolean;
  /** Leads from an open role's allocation to swapping a person into that role, for all of its allocations. */
  onSwap?(role: string): void;
}

/** `value` to `digits` decimals, without a float's tail. */
const rounded = (value: number, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

/** Whether `project` takes new allocations: it is neither archived nor done. */
export const takesAllocations = (project: PlanningProject) => !project.archived && project.status !== 'done';

/**
 * The projects that take allocations, neither archived nor done, as the select lists them: by client, each client
 * where its first project is in the plan's order, those of no client under their own heading. `kept`, the project of an
 * allocation being changed, stays one of them.
 */
export function openProjects(
  data: PlanningData,
  noClient: string,
  kept?: string,
): { project: PlanningProject; group: string }[] {
  const listed = [...data.projects.values()]
    .filter((project) => takesAllocations(project) || project.id === kept)
    .map((project) => ({
      project,
      group: (project.clientId === null ? undefined : data.clients.get(project.clientId)?.name) ?? noClient,
    }));
  const groups = [...new Set(listed.map((item) => item.group))];
  return listed.sort((one, other) => groups.indexOf(one.group) - groups.indexOf(other.group));
}

/**
 * Whom the form offers: the people by team, those without one first, then the open roles; nobody who has left but
 * `kept`, whose allocation it is.
 */
function choices(people: readonly PlanRow[], today: string, openRoles: string, kept?: string): Choice[] {
  const current = people.filter(
    (row) =>
      row.activeUntil === null || (row.kind === 'person' && row.activeUntil >= today) || (kept && row.id === kept),
  );
  const by = (kind: PlanRow['kind']) => current.filter((row) => row.kind === kind);
  return [
    ...by('person').map((row) => ({ value: row.id, label: row.name, ...(row.team ? { group: row.team } : {}) })),
    ...by('role').map((row) => ({ value: row.id, label: row.name, group: openRoles })),
  ];
}

/**
 * The hours a day an allocation on `project` starts at: the project's own default (the plan's is new projects'), at
 * most the person's day; their whole day without one.
 */
function startingHours(data: PlanningData, project: PlanningProject | undefined, person: PlanRow | undefined): number {
  const day = person && person.capacity > 0 ? person.capacity : null;
  const wanted = project?.defaultAmount ?? day ?? data.hoursPerDay;
  return day === null ? wanted : Math.min(wanted, day);
}

/** The instants of the days `first` to `last` in `zone`; null while they're incomplete. */
function spanOf(first: string, last: string, zone: string): { start: string; end: string } | null {
  if (!DAY.test(first) || !DAY.test(last) || last < first) return null;
  try {
    return { start: dayStart(first, zone), end: dayStart(nextDay(last), zone) };
  } catch {
    return null;
  }
}

/** Its texts say Planning's words, and its times are the plan's zone's (a dry run's "over 100% from …"). */
export function AllocateDialog(props: AllocateProps) {
  const { language } = useI18n();
  return (
    <WordsProvider messages={planningWords(language)} timeZone={props.data.zone}>
      <AllocateForm {...props} />
    </WordsProvider>
  );
}

/** The days an allocation covers in `zone`, both included; one that isn't of whole days, the days it touches. */
function daysOf(booking: Booking, zone: string): { first: string; last: string } {
  return (
    allDayOf(booking.start, booking.end, zone) ?? {
      first: dayIn(booking.start, zone),
      last: dayIn(new Date(Date.parse(booking.end) - 1).toISOString(), zone),
    }
  );
}

export function ChangeDialog(props: ChangeProps) {
  const { booking, removable, onSwap, ...rest } = props;
  const { first, last } = daysOf(booking, props.data.zone);
  return <AllocateDialog {...rest} start={first} end={last} change={{ booking, removable, onSwap }} />;
}

function AllocateForm(props: AllocateProps) {
  const { t, tag, translator } = useI18n();
  const { library } = useClients();
  const { data, people } = props;
  const booking = props.change?.booking;
  const [held] = booking?.resources ?? [];
  const noClient = t('app.planning.shared.noClient');
  const listed = openProjects(data, noClient, booking?.booking_type_id);
  const [today] = useState(() => todayIn(data.zone));
  const [personId, setPersonId] = useState(props.person?.id ?? held?.resource_id ?? '');
  const personOf = (id: string) => (id === props.person?.id ? props.person : people.find((row) => row.id === id));
  const person = personOf(personId);
  // Until someone is chosen, percent are those of the plan's working day.
  const capacity = person?.capacity ?? data.hoursPerDay;
  const [projectId, setProjectId] = useState(booking?.booking_type_id ?? props.project ?? listed[0]?.project.id ?? '');
  const projectOf = (id: string) => listed.find((item) => item.project.id === id)?.project;
  const project = projectOf(projectId);
  const [days, setDays] = useState({ first: props.start, last: props.end });
  const [unit, setUnit] = useState<Unit>('hours');
  /** What `next`'s allocations of `who` start at, in `as`. */
  const seed = (next: PlanningProject | undefined, as: Unit, who = person) => {
    const hours = startingHours(data, next, who);
    const day = who?.capacity ?? data.hoursPerDay;
    return String(as === 'percent' && day > 0 ? rounded((hours / day) * 100, 1) : hours);
  };
  /** The hours a day it holds; without an amount of its own, the person's whole day. */
  const heldHours = held ? (held.amount ?? capacity) : null;
  const [given, setGiven] = useState(() => (heldHours === null ? seed(project, 'hours') : String(heldHours)));
  // Until the planner types an amount, it follows the project chosen; an allocation that exists has one.
  const [amountTyped, setAmountTyped] = useState(booking !== undefined);
  // Untouched, it follows the project: a tentative project's allocations start tentative.
  const [tentative, setTentative] = useState<boolean | null>(booking ? booking.tentative === true : null);
  const [note, setNote] = useState(booking?.description ?? '');
  /** Why it couldn't be removed. */
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const refused = useRef<HTMLDivElement>(null);
  const [removing, setRemoving] = useState(false);
  /** A new project is being made, in a dialog over this one. */
  const [making, setMaking] = useState(false);
  // It stands over the fields, which may be scrolled away from there.
  useEffect(() => {
    if (refusal) refused.current?.focus();
  }, [refusal]);

  const typed = given.trim() === '' ? Number.NaN : Number(given);
  const asHours = unit === 'hours' ? typed : rounded((capacity * typed) / 100);
  const hours = Number.isFinite(asHours) && asHours > 0 ? asHours : null;
  const isTentative = tentative ?? project?.status === 'tentative';
  const span = spanOf(days.first, days.last, data.zone);
  const body: BookingIn | null =
    person && project && span && hours !== null
      ? {
          booking_type_id: project.id,
          start: span.start,
          end: span.end,
          resources: [{ resource_id: person.id, amount: hours }],
          booked_for: person.userId,
          ...(isTentative ? { tentative: true } : {}),
          ...(note.trim() ? { description: note.trim() } : {}),
        }
      : null;
  /** What was changed of `booking`: only that is sent. */
  const changes = (made: BookingIn, of: Booking): BookingPatch => {
    const other = made.resources[0]?.resource_id !== held?.resource_id;
    const moved = days.first !== props.start || days.last !== props.end;
    const description = note.trim() || null;
    return {
      ...(made.booking_type_id === of.booking_type_id ? {} : { booking_type_id: made.booking_type_id }),
      ...(moved ? { start: made.start, end: made.end } : {}),
      ...(other || hours !== heldHours ? { resources: made.resources } : {}),
      ...(other ? { booked_for: made.booked_for ?? null } : {}),
      ...(isTentative === (of.tentative === true) ? {} : { tentative: isTentative }),
      ...(description === (of.description?.trim() || null) ? {} : { description }),
    };
  };
  const patch = body && booking ? changes(body, booking) : null;
  const check = useCheck(booking ? patch : body, booking?.id);
  const away = useAway(data, check.answer?.warnings ?? NONE, people);

  const switchTo = (next: Unit) => {
    if (next === unit) return;
    if (Number.isFinite(typed) && capacity > 0) {
      setGiven(String(next === 'percent' ? rounded((typed / capacity) * 100, 1) : rounded((capacity * typed) / 100)));
    }
    setUnit(next);
  };
  const choosePerson = (id: string) => {
    setPersonId(id);
    if (!amountTyped) setGiven(seed(project, unit, personOf(id)));
  };
  const chooseProject = (id: string) => {
    setProjectId(id);
    if (!amountTyped) setGiven(seed(projectOf(id), unit));
  };
  const changeFirst = (first: string) =>
    // The last day follows the first: a later first day never leaves an impossible span behind.
    setDays((current) => ({ first, last: current.last === '' || current.last < first ? first : current.last }));

  async function submit() {
    const missing = [
      ...(person ? [] : [{ path: ['person'], code: 'app.planning.allocate.choosePerson' }]),
      ...(project ? [] : [{ path: ['booking_type_id'], code: 'app.planning.allocate.chooseProject' }]),
      ...(span ? [] : [{ path: ['start'], code: 'app.planning.allocate.chooseDays' }]),
      ...(hours === null ? [{ path: ['resources'], code: 'app.planning.allocate.amountNeeded' }] : []),
    ];
    if (missing.length > 0 || !body) throw formProblem(missing);
    const said = { name: person?.name ?? '', project: project?.name ?? '' };
    if (!booking) {
      await unwrap(library.POST('/v1/bookings', { body }));
      props.onDone(t('app.planning.schedule.saved', said));
    } else if (!patch || Object.keys(patch).length === 0) {
      props.onDone(t('app.admin.unchanged'));
    } else {
      try {
        const params = { path: { booking_id: booking.id }, header: { 'If-Match': `"${booking.version}"` } };
        await unwrap(library.PATCH('/v1/bookings/{booking_id}', { params, body: patch }));
      } catch (error) {
        if (!outdated(error)) throw error;
        return;
      }
      props.onDone(t('app.planning.change.saved', said));
    }
  }

  /** Whether `error` says someone else changed or removed it meanwhile; the page then says so instead of the form. */
  const outdated = (error: unknown): boolean => {
    const { problem } = problemOf(error);
    if (problem.status !== 412 && problem.status !== 404) return false;
    props.onDone(problem.status === 404 ? t('app.planning.change.gone') : translator.formatProblem(problem));
    return true;
  };

  const holder = people.find((row) => row.id === held?.resource_id);
  // A closed role isn't among the open ones, which take a person.
  const open = holder?.kind === 'role' && holder.activeUntil === null;
  const swap = open && data.can.plan ? props.change?.onSwap : undefined;
  /** Whom and what the allocation is, whatever the form holds by now. */
  const kept = {
    name: holder?.name ?? '',
    project: (booking && data.projects.get(booking.booking_type_id)?.name) ?? '',
  };
  async function remove(of: Booking) {
    setRefusal(null);
    setRemoving(true);
    try {
      const params = { path: { booking_id: of.id }, header: { 'If-Match': `"${of.version}"` } };
      await unwrap(library.DELETE('/v1/bookings/{booking_id}', { params }));
      props.onDone(t('app.planning.change.removed', kept));
    } catch (error) {
      if (outdated(error)) return;
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
    } finally {
      setRemoving(false);
    }
  }

  const other =
    hours === null || !person || capacity <= 0
      ? undefined
      : unit === 'hours'
        ? t('app.planning.allocate.asPercent', { ratio: hours / capacity, capacity })
        : t('app.planning.allocate.asHours', { hours });
  return (
    <FormDialog
      title={t(booking ? 'app.planning.change.title' : 'app.planning.allocate.title')}
      submit={t(booking ? 'app.planning.change.submit' : 'app.planning.allocate.submit')}
      disabled={removing}
      onClose={props.onClose}
      onSubmit={submit}
      instead={
        listed.length === 0 && (
          <>
            <Typography sx={{ mb: 2 }}>
              {t(data.can.plan ? 'app.planning.allocate.addProject' : 'app.planning.allocate.noProjects')}
            </Typography>
            <Actions>
              {data.can.plan && (
                <Button variant="contained" color="primary" onClick={() => setMaking(true)}>
                  {t('app.planning.projects.new')}
                </Button>
              )}
              <Button onClick={props.onClose}>{t('app.cancel')}</Button>
            </Actions>
            {making && (
              <ProjectDialog
                data={data}
                reload={props.reload}
                onClose={() => setMaking(false)}
                onSaved={(_, id) => {
                  setMaking(false);
                  if (id) setProjectId(id);
                  props.reload();
                }}
              />
            )}
          </>
        )
      }
      more={
        booking &&
        props.change?.removable && (
          <ConfirmButton
            label={t('app.planning.change.remove')}
            confirm={t('app.planning.change.removeConfirm')}
            question={t('app.planning.change.removeQuestion', kept)}
            disabled={removing}
            onConfirm={() => void remove(booking)}
          />
        )
      }
    >
      {refusal && (
        <Notice ref={refused} kind="error" tabIndex={-1}>
          {translator.formatProblem(refusal)}
        </Notice>
      )}
      {props.person ? (
        <Typography sx={{ color: 'text.secondary', overflowWrap: 'anywhere' }}>
          {t(props.person.kind === 'role' ? 'app.planning.allocate.forRole' : 'app.planning.allocate.forPerson', {
            name: props.person.name,
            capacity,
          })}
        </Typography>
      ) : (
        <SelectField
          name="person"
          label={t('app.planning.shared.person')}
          {...(person ? { hint: t('app.planning.shared.hoursPerDay', { hours: capacity }) } : {})}
          value={personId}
          onChange={choosePerson}
          options={[
            ...(booking ? [] : [{ value: '', label: t('app.planning.swap.choose') }]),
            ...choices(people, today, t('app.planning.shared.openRoles'), held?.resource_id),
          ]}
        />
      )}
      {swap && holder && <SwapIn onSwap={() => swap(holder.id)} />}
      <Box sx={{ display: 'grid', gridTemplateColumns: { sm: '1fr 1fr' }, alignItems: 'start', gap: '18px 12px' }}>
        <SelectField
          name="booking_type_id"
          label={t('app.planning.shared.project')}
          value={projectId}
          onChange={chooseProject}
          options={listed.map((item) => ({ value: item.project.id, label: item.project.name, group: item.group }))}
        />
        {/* The amount's own label says it to who sees it beside its unit. */}
        <FieldGroup name="resources" legend={t('app.planning.allocate.amount')} sx={{ '& > legend': HEARD }}>
          <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
            {/* Its texts are longer than a number: they go on above and below the unit's buttons. */}
            <Box
              sx={{
                flex: '1 1 0',
                minWidth: 0,
                '& label, & p': { maxWidth: 'none', overflow: 'visible', whiteSpace: 'nowrap' },
              }}
            >
              <Field
                name="amount"
                label={t(`app.planning.allocate.unit.${unit}`)}
                {...(other ? { hint: other } : {})}
                type="number"
                inputMode="decimal"
                min={0}
                step="any"
                value={given}
                onChange={(event) => {
                  setGiven(event.target.value);
                  setAmountTyped(true);
                }}
              />
            </Box>
            {capacity > 0 && (
              <ToggleButtonGroup
                exclusive
                value={unit}
                // Pressing the unit it is in leaves it there.
                onChange={(_, next: Unit | null) => switchTo(next ?? unit)}
                // Beside the field itself, under the line its label takes.
                sx={{ flex: 'none', mt: 'calc(0.8125rem * 1.45 + 6px)' }}
              >
                {UNITS.map((item) => (
                  <ToggleButton key={item} value={item}>
                    {t(`app.planning.allocate.in.${item}`)}
                  </ToggleButton>
                ))}
              </ToggleButtonGroup>
            )}
          </Box>
        </FieldGroup>
      </Box>
      <div>
        <Pair>
          <DayField name="start" label={t('app.planning.allocate.first')} value={days.first} onChange={changeFirst} />
          <DayField
            name="end"
            label={t('app.planning.allocate.last')}
            value={days.last}
            min={days.first || undefined}
            onChange={(value) => setDays({ ...days, last: value })}
          />
        </Pair>
        <Typography variant="body2" sx={{ mt: 0.5, color: 'text.secondary' }}>
          {t('app.planning.shared.zone', { zone: data.zone })}
        </Typography>
      </div>
      <CheckboxField
        name="tentative"
        label={t('app.planning.allocate.tentative')}
        hint={t('app.planning.allocate.tentativeHint')}
        checked={isTentative}
        onChange={setTentative}
      />
      <TextAreaField
        name="description"
        label={t('app.planning.allocate.note')}
        hint={t('app.planning.allocate.noteHint')}
        rows={2}
        maxLength={MAX_NOTE}
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
      <CheckLines
        check={check}
        waiting={t('app.planning.allocate.checking')}
        lines={linesOf(check, project, away, translator, tag)}
      />
    </FormDialog>
  );
}

/** From an open role's allocation to swapping a person into the role, which takes this dialog's place. */
function SwapIn(props: { onSwap(): void }) {
  const { t } = useI18n();
  const leave = useDialogLeave();
  return (
    <Button size="small" sx={{ justifySelf: 'start' }} onClick={() => leave(props.onSwap)}>
      {t('app.planning.roles.swap')}
    </Button>
  );
}

/**
 * What the check says: the hours the project's budget counts and what is left of it (or how far over it goes), the
 * warnings (over 100%, away), or why it would be refused.
 */
function linesOf(
  check: Check,
  project: PlanningProject | undefined,
  away: Away,
  translator: Translator,
  tag: string,
): CheckLine[] {
  const { t } = translator;
  const { answer, problem } = check;
  const budget = project?.budget ?? null;
  const lines: CheckLine[] = [];
  const counted = budget ? answer?.usage?.find((item) => item.quota_id === budget.quotaId) : undefined;
  if (counted && budget) {
    const hours = counted.amount;
    if (budget.hours === null) lines.push({ text: t('app.planning.allocate.counted', { hours }), tone: 'info' });
    else if (counted.remaining < 0) {
      lines.push({
        text: t('app.planning.allocate.countedOver', { hours, over: -counted.remaining }),
        tone: 'warning',
      });
    } else
      lines.push({ text: t('app.planning.allocate.countedLeft', { hours, left: counted.remaining }), tone: 'info' });
    lines.push({ text: t('app.planning.allocate.countedNote'), tone: 'info' });
  }
  const own = (answer?.warnings ?? NONE).filter(
    (warning) => !(counted && warning.code === EXCEEDED && warning.params.quota_id === budget?.quotaId),
  );
  lines.push(...warningLines(own, away, t, tag));
  if (problem) {
    for (const text of translator.formatProblem(problem).split('\n')) lines.push({ text, tone: 'error' });
  }
  return lines;
}
