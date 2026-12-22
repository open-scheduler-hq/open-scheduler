/**
 * Allocating on Resource planning (M10 spec §7.1, §7.2): one person or open role, drawn on the Schedule, on a project
 * for some days, in hours a day or in percent of their day (a switch; an allocation always stores hours a day),
 * tentative or confirmed, with a note. The amount starts at the chosen project's own default (a whole day without one)
 * and follows the project until the planner types one. As the form changes, the server's dry run says how many hours
 * the project's budget counts (working days of the person's calendar; leave isn't taken off) and what it warns of:
 * over 100%, away, over the budget. The server decides again when it is sent, so a refusal shows as a sentence and
 * doesn't lock the button.
 *
 * Days are picked and shown in the plan's zone, never the browser's. An allocation of someone without an account, an
 * open role included, is nobody's (`booked_for: null`): left out, it would be the planner's own.
 */
import type { Booking } from '@open-scheduler/core';
import { useId, useState } from 'react';
import { formProblem } from '../../admin/refusal';
import { dayStart, nextDay } from '../../admin/zoned';
import { unwrap } from '../../api/problems';
import { useI18n, WordsProvider } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { Dialog } from '../../ui/dialog';
import { Field, FieldGroup, SelectField, TextAreaField } from '../../ui/field';
import { Form } from '../../ui/form';
import { type BookingIn, type Check, useCheck } from '../leave/use-check';
import type { PlanningData, PlanningProject, PlanRow } from './data';
import { planningWords } from './words';

type Unit = 'hours' | 'percent';

const UNITS: readonly Unit[] = ['hours', 'percent'];
const DAY = /^[1-9]\d{3}-\d{2}-\d{2}$/;
const MAX_NOTE = 2000;
/** The engine's sentence for a quota gone over: the budget's own line says it instead. */
const EXCEEDED = 'quota.exceeded';

export interface AllocateProps {
  data: PlanningData;
  /** Whom it's for: a person or an open role of the plan. */
  person: PlanRow;
  /** The first and the last day (`YYYY-MM-DD`, in the plan's zone), both included. */
  start: string;
  end: string;
  onSaved(booking: Booking): void;
  onClose(): void;
}

/** `value` to `digits` decimals, without a float's tail. */
const rounded = (value: number, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

/**
 * The projects that take allocations, neither archived nor done, as the select lists them: by client, each client
 * where its first project is in the plan's order, those of no client under their own heading.
 */
export function openProjects(data: PlanningData, noClient: string): { project: PlanningProject; group: string }[] {
  const listed = [...data.projects.values()]
    .filter((project) => !project.archived && project.status !== 'done')
    .map((project) => ({
      project,
      group: (project.clientId === null ? undefined : data.clients.get(project.clientId)?.name) ?? noClient,
    }));
  const groups = [...new Set(listed.map((item) => item.group))];
  return listed.sort((one, other) => groups.indexOf(one.group) - groups.indexOf(other.group));
}

/**
 * The hours a day an allocation on `project` starts at: the project's own default (the plan's is new projects'), at
 * most the person's day; their whole day without one.
 */
function startingHours(data: PlanningData, project: PlanningProject | undefined, person: PlanRow): number {
  const day = person.capacity > 0 ? person.capacity : null;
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

function AllocateForm(props: AllocateProps) {
  const { t } = useI18n();
  const { library } = useClients();
  const { data, person } = props;
  const listed = openProjects(data, t('app.planning.shared.noClient'));
  const capacity = person.capacity;
  const [projectId, setProjectId] = useState(listed[0]?.project.id ?? '');
  const projectOf = (id: string) => listed.find((item) => item.project.id === id)?.project;
  const project = projectOf(projectId);
  const [days, setDays] = useState({ first: props.start, last: props.end });
  const [unit, setUnit] = useState<Unit>('hours');
  /** What `next`'s allocations start at, in `as`. */
  const seed = (next: PlanningProject | undefined, as: Unit) => {
    const hours = startingHours(data, next, person);
    return String(as === 'percent' && capacity > 0 ? rounded((hours / capacity) * 100, 1) : hours);
  };
  const [given, setGiven] = useState(() => seed(project, 'hours'));
  // Until the planner types an amount, it follows the project chosen.
  const [amountTyped, setAmountTyped] = useState(false);
  // Untouched, it follows the project: a tentative project's allocations start tentative.
  const [tentative, setTentative] = useState<boolean | null>(null);
  const [note, setNote] = useState('');
  const amountId = useId();
  const tentativeId = useId();

  const typed = given.trim() === '' ? Number.NaN : Number(given);
  const asHours = unit === 'hours' ? typed : rounded((capacity * typed) / 100);
  const hours = Number.isFinite(asHours) && asHours > 0 ? asHours : null;
  const isTentative = tentative ?? project?.status === 'tentative';
  const span = spanOf(days.first, days.last, data.zone);
  const body: BookingIn | null =
    project && span && hours !== null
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
  const check = useCheck(body);

  const switchTo = (next: Unit) => {
    if (next === unit) return;
    if (Number.isFinite(typed) && capacity > 0) {
      setGiven(String(next === 'percent' ? rounded((typed / capacity) * 100, 1) : rounded((capacity * typed) / 100)));
    }
    setUnit(next);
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
      ...(project ? [] : [{ path: ['booking_type_id'], code: 'app.planning.allocate.chooseProject' }]),
      ...(span ? [] : [{ path: ['start'], code: 'app.planning.allocate.chooseDays' }]),
      ...(hours === null ? [{ path: ['resources'], code: 'app.planning.allocate.amountNeeded' }] : []),
    ];
    if (missing.length > 0 || !body) throw formProblem(missing);
    props.onSaved(await unwrap(library.POST('/v1/bookings', { body })));
  }

  const cancel = (
    <button type="button" className="button" onClick={props.onClose}>
      {t('app.cancel')}
    </button>
  );
  const other =
    hours === null || capacity <= 0
      ? undefined
      : unit === 'hours'
        ? t('app.planning.allocate.asPercent', { ratio: hours / capacity, capacity })
        : t('app.planning.allocate.asHours', { hours });
  return (
    <Dialog title={t('app.planning.allocate.title')} onClose={props.onClose} className="planning-allocate">
      {listed.length === 0 ? (
        <>
          <p>{t('app.planning.allocate.noProjects')}</p>
          {cancel}
        </>
      ) : (
        <Form onSubmit={submit} submit={t('app.planning.allocate.submit')} actions={cancel}>
          <p className="planning-allocate-who">
            {t(person.kind === 'role' ? 'app.planning.allocate.forRole' : 'app.planning.allocate.forPerson', {
              name: person.name,
              capacity,
            })}
          </p>
          <SelectField
            name="booking_type_id"
            label={t('app.planning.shared.project')}
            value={projectId}
            onChange={(event) => chooseProject(event.target.value)}
            options={listed.map((item) => ({ value: item.project.id, label: item.project.name, group: item.group }))}
          />
          <div className="planning-allocate-days">
            <Field
              name="start"
              type="date"
              label={t('app.planning.allocate.first')}
              value={days.first}
              onChange={(event) => changeFirst(event.target.value)}
            />
            <Field
              name="end"
              type="date"
              label={t('app.planning.allocate.last')}
              value={days.last}
              min={days.first || undefined}
              onChange={(event) => setDays({ ...days, last: event.target.value })}
            />
          </div>
          <p className="field-hint planning-allocate-zone">{t('app.planning.shared.zone', { zone: data.zone })}</p>
          <FieldGroup name="resources" legend={t('app.planning.allocate.amount')}>
            {capacity > 0 && (
              <div className="choices planning-allocate-units">
                {UNITS.map((item) => (
                  <label key={item} className="choice">
                    <input
                      type="radio"
                      name="unit"
                      value={item}
                      checked={unit === item}
                      onChange={() => switchTo(item)}
                    />{' '}
                    {t(`app.planning.allocate.in.${item}`)}
                  </label>
                ))}
              </div>
            )}
            <div className="field">
              <label htmlFor={amountId}>{t(`app.planning.allocate.unit.${unit}`)}</label>
              <input
                id={amountId}
                name="amount"
                type="number"
                inputMode="decimal"
                min={0}
                step="any"
                value={given}
                aria-describedby={other ? `${amountId}-hint` : undefined}
                onChange={(event) => {
                  setGiven(event.target.value);
                  setAmountTyped(true);
                }}
              />
              {other && (
                <p id={`${amountId}-hint`} className="field-hint">
                  {other}
                </p>
              )}
            </div>
          </FieldGroup>
          <div className="field checkbox-field">
            <label>
              <input
                type="checkbox"
                name="tentative"
                checked={isTentative}
                aria-describedby={`${tentativeId}-hint`}
                onChange={(event) => setTentative(event.currentTarget.checked)}
              />{' '}
              {t('app.planning.allocate.tentative')}
            </label>
            <p id={`${tentativeId}-hint`} className="field-hint">
              {t('app.planning.allocate.tentativeHint')}
            </p>
          </div>
          <TextAreaField
            name="description"
            label={t('app.planning.allocate.note')}
            hint={t('app.planning.allocate.noteHint')}
            rows={2}
            maxLength={MAX_NOTE}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
          <CheckLines check={check} project={project} />
        </Form>
      )}
    </Dialog>
  );
}

/**
 * What the check says: the hours the project's budget counts and what is left of it (or how far over it goes), the
 * warnings (over 100%, away), or why it would be refused. "Checking…" only until the first answer: checked again, what
 * it said stays, marked busy, so the buttons under it don't move with each pause in typing.
 */
function CheckLines(props: { check: Check; project: PlanningProject | undefined }) {
  const { t, translator } = useI18n();
  const { answer, problem, checking } = props.check;
  const budget = props.project?.budget ?? null;
  const lines: { text: string; tone: 'info' | 'warning' | 'error' }[] = [];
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
  for (const warning of answer?.warnings ?? []) {
    if (counted && warning.code === EXCEEDED && warning.params.quota_id === budget?.quotaId) continue;
    lines.push({ text: t(warning.code, warning.params), tone: 'warning' });
  }
  if (problem) {
    for (const text of translator.formatProblem(problem).split('\n')) lines.push({ text, tone: 'error' });
  }
  const first = answer === null && problem === null;
  return (
    <div className="planning-check" role="status" aria-busy={checking || undefined}>
      {checking && first && lines.length === 0 && (
        <p className="planning-check-line field-hint">{t('app.planning.allocate.checking')}</p>
      )}
      {lines.map((line) => (
        <p key={line.text} className={`planning-check-line planning-check-${line.tone}`}>
          {line.text}
        </p>
      ))}
    </div>
  );
}
