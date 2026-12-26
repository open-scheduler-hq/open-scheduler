/**
 * Allocating on Resource planning (M10 spec §7.1, §7.2): one person or open role, drawn on the Schedule or chosen in
 * the form, on a project for some days, in hours a day or in percent of their day (a switch; an allocation always
 * stores hours a day), tentative or confirmed, with a note. The amount starts at the chosen project's own default (a whole day without one)
 * and follows the project until the planner types one. As the form changes, the server's dry run says how many hours
 * the project's budget counts (working days of the person's calendar; leave isn't taken off) and what it warns of:
 * over 100%, away, over the budget. The server decides again when it is sent, so a refusal shows as a sentence and
 * doesn't lock the button.
 *
 * Days are picked and shown in the plan's zone, never the browser's. An allocation of someone without an account, an
 * open role included, is nobody's (`booked_for: null`): left out, it would be the planner's own.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import type { Booking, Translator } from '@open-scheduler/core';
import { useState } from 'react';
import { formProblem } from '../../admin/refusal';
import { dayStart, nextDay, todayIn } from '../../admin/zoned';
import { unwrap } from '../../api/problems';
import { useI18n, WordsProvider } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { Actions } from '../../ui/actions';
import { DayField } from '../../ui/day-field';
import { Dialog } from '../../ui/dialog';
import { CheckboxField, type Choice, Field, FieldGroup, SelectField, TextAreaField } from '../../ui/field';
import { Form } from '../../ui/form';
import { Pair } from '../../ui/pair';
import { type BookingIn, type Check, useCheck } from '../parts/use-check';
import type { PlanningData, PlanningProject, PlanRow } from './data';
import { type CheckLine, CheckLines } from './parts';
import { planningWords } from './words';

type Unit = 'hours' | 'percent';

const UNITS: readonly Unit[] = ['hours', 'percent'];
const DAY = /^[1-9]\d{3}-\d{2}-\d{2}$/;
const MAX_NOTE = 2000;
/** The engine's sentence for a quota gone over: the budget's own line says it instead. */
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
  onSaved(booking: Booking): void;
  onClose(): void;
}

/** `value` to `digits` decimals, without a float's tail. */
const rounded = (value: number, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

/** Whether `project` takes new allocations: it is neither archived nor done. */
export const takesAllocations = (project: PlanningProject) => !project.archived && project.status !== 'done';

/**
 * The projects that take allocations, as the select lists them: by client, each client
 * where its first project is in the plan's order, those of no client under their own heading.
 */
export function openProjects(data: PlanningData, noClient: string): { project: PlanningProject; group: string }[] {
  const listed = [...data.projects.values()].filter(takesAllocations).map((project) => ({
    project,
    group: (project.clientId === null ? undefined : data.clients.get(project.clientId)?.name) ?? noClient,
  }));
  const groups = [...new Set(listed.map((item) => item.group))];
  return listed.sort((one, other) => groups.indexOf(one.group) - groups.indexOf(other.group));
}

/** Whom the form offers: the people by team, those without one first, then the open roles; nobody who has left. */
function choices(people: readonly PlanRow[], today: string, openRoles: string): Choice[] {
  const current = people.filter(
    (row) => row.activeUntil === null || (row.kind === 'person' && row.activeUntil >= today),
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

function AllocateForm(props: AllocateProps) {
  const { t, translator } = useI18n();
  const { library } = useClients();
  const { data, people } = props;
  const listed = openProjects(data, t('app.planning.shared.noClient'));
  const [today] = useState(() => todayIn(data.zone));
  const [personId, setPersonId] = useState(props.person?.id ?? '');
  const personOf = (id: string) => (id === props.person?.id ? props.person : people.find((row) => row.id === id));
  const person = personOf(personId);
  // Until someone is chosen, percent are those of the plan's working day.
  const capacity = person?.capacity ?? data.hoursPerDay;
  const [projectId, setProjectId] = useState(props.project ?? listed[0]?.project.id ?? '');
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
  const [given, setGiven] = useState(() => seed(project, 'hours'));
  // Until the planner types an amount, it follows the project chosen.
  const [amountTyped, setAmountTyped] = useState(false);
  // Untouched, it follows the project: a tentative project's allocations start tentative.
  const [tentative, setTentative] = useState<boolean | null>(null);
  const [note, setNote] = useState('');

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
  const check = useCheck(body);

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
    props.onSaved(await unwrap(library.POST('/v1/bookings', { body })));
  }

  const cancel = <Button onClick={props.onClose}>{t('app.cancel')}</Button>;
  const other =
    hours === null || !person || capacity <= 0
      ? undefined
      : unit === 'hours'
        ? t('app.planning.allocate.asPercent', { ratio: hours / capacity, capacity })
        : t('app.planning.allocate.asHours', { hours });
  return (
    <Dialog title={t('app.planning.allocate.title')} onClose={props.onClose}>
      {listed.length === 0 ? (
        <>
          <Typography sx={{ mb: 2 }}>{t('app.planning.allocate.noProjects')}</Typography>
          <Actions>{cancel}</Actions>
        </>
      ) : (
        <Form onSubmit={submit} submit={t('app.planning.allocate.submit')} actions={cancel}>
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
                { value: '', label: t('app.planning.swap.choose') },
                ...choices(people, today, t('app.planning.shared.openRoles')),
              ]}
            />
          )}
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
              <DayField
                name="start"
                label={t('app.planning.allocate.first')}
                value={days.first}
                onChange={changeFirst}
              />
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
            lines={linesOf(check, project, translator)}
          />
        </Form>
      )}
    </Dialog>
  );
}

/**
 * What the check says: the hours the project's budget counts and what is left of it (or how far over it goes), the
 * warnings (over 100%, away), or why it would be refused.
 */
function linesOf(check: Check, project: PlanningProject | undefined, translator: Translator): CheckLine[] {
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
  for (const warning of answer?.warnings ?? []) {
    if (counted && warning.code === EXCEEDED && warning.params.quota_id === budget?.quotaId) continue;
    lines.push({ text: t(warning.code, warning.params), tone: 'warning' });
  }
  if (problem) {
    for (const text of translator.formatProblem(problem).split('\n')) lines.push({ text, tone: 'error' });
  }
  return lines;
}
