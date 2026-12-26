/**
 * Leave's request form (M10 spec §5.3): whom it's for (only for who may book for others), the type, the days with their
 * halves, and a note. As they change, the server's dry run says how many working days that is, what's left of the
 * allowance and what the rules say; the server decides again when it's sent, so a refusal here doesn't lock the button.
 *
 * Leave for a person without an account is for nobody's account (`booked_for: null`): left out, it would become the
 * leave of whoever records it. What the form says of times, a refusal's too, is in the company's zone (§6.3).
 *
 * With nobody in People there is nobody to choose: the dialog says so, with the way to add someone, not the form. Who
 * isn't in People themself gets the form once the people are read: before that, there may be nobody.
 *
 * The same form changes leave that is there (`ChangeDialog`): all but whose it is. It sends what differs, with the
 * version it was opened with, so a change made meanwhile isn't overwritten.
 */
import EventNoteOutlined from '@mui/icons-material/EventNoteOutlined';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import LinearProgress from '@mui/material/LinearProgress';
import Typography from '@mui/material/Typography';
import {
  type ApiClient,
  type Booking,
  type BookingPatch,
  changedPatch,
  type FieldDef,
  openTypes,
  storedDraft,
  type Translator,
} from '@open-scheduler/core';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { CustomFields, type CustomFieldsHandle } from '../../admin/custom-fields';
import { formProblem } from '../../admin/refusal';
import { problemOf, unwrap } from '../../api/problems';
import { useApi } from '../../api/use-api';
import { useI18n, WordsProvider } from '../../i18n/provider';
import { canWritePeople, useDirectory } from '../../people/directory';
import { stale } from '../../reads/decide';
import { useClients } from '../../session/session';
import { Actions } from '../../ui/actions';
import { DayField } from '../../ui/day-field';
import { Dialog } from '../../ui/dialog';
import { TextAreaField } from '../../ui/field';
import { firstControl } from '../../ui/focus';
import { Form } from '../../ui/form';
import { Loaded } from '../../ui/loaded';
import { Notice } from '../../ui/notice';
import { PersonAvatar } from '../../ui/person-avatar';
import { type BookingIn, type Check, useCheck } from '../parts/use-check';
import { type LeaveData, type LeavePerson, readPeople } from './data';
import { type Days, daysOf, type Part, spanOf } from './dates';
import { isPlanned, usePlanned } from './planned';
import { PartField, PersonField, TypeField } from './request-fields';
import { leaveWords } from './words';

export interface RequestInitial {
  typeId?: string;
  personId?: string;
  days?: Days;
  note?: string;
  /** The values of the type's custom fields. */
  fields?: Record<string, unknown>;
  /** A sentence above the form: where its values came from. */
  intro?: string;
  /** What the form is called, and its button, as long as it asks for the type it was opened with. */
  title?: string;
}

const NO_DAYS: Days = { first: '', last: '', firstPart: 'day', lastPart: 'day' };
const MAX_NOTE = 2000;

/**
 * Who was in People when they were last read, by workspace: a form opened again shows them at once while they are read
 * again. Never that there was nobody: the way on from there is to add someone.
 */
const lastRead = new WeakMap<ApiClient, Map<string, readonly LeavePerson[]>>();

function usePeople(workspace: string, wanted: boolean) {
  const { library } = useClients();
  const read = useApi(
    async (signal) => {
      if (!wanted) return [];
      const people = await readPeople(library, workspace, signal);
      const known = lastRead.get(library) ?? new Map<string, readonly LeavePerson[]>();
      if (people.length > 0) known.set(workspace, people);
      else known.delete(workspace);
      lastRead.set(library, known);
      return people;
    },
    [library, workspace, wanted],
  );
  return { ...read, data: read.data ?? (wanted ? lastRead.get(library)?.get(workspace) : undefined) };
}

/** What a page says once leave is saved: "Requested.", or for whom, when it isn't the person's own. */
export function savedText(t: Translator['t'], booking: Booking, person: LeavePerson, own: LeavePerson | null): string {
  const requested = booking.status === 'requested';
  if (person.id === own?.id) return t(requested ? 'app.leave.home.requested' : 'app.leave.home.saved');
  return t(requested ? 'app.leave.home.requestedFor' : 'app.leave.home.recordedFor', { name: person.name });
}

/** Whether a change sent `before` back for approval: it was approved, or a first stage of it was. */
const waitsAgain = (before: Booking, after: Booking) =>
  after.status === 'requested' &&
  (before.status !== 'requested' || (before.approval_stage ?? null) !== (after.approval_stage ?? null));

/** What a page says once leave is changed: "Changed.", and that it waits again where it does. */
export function changedText(t: Translator['t'], before: Booking, after: Booking): string {
  return t(waitsAgain(before, after) ? 'app.leave.change.doneWaits' : 'app.leave.change.done');
}

/** `days` with its halves as one day or several have them: one part on one day, no morning start or afternoon end. */
function tidy(days: Days): Days {
  if (days.first === days.last) return { ...days, lastPart: days.firstPart };
  return {
    ...days,
    firstPart: days.firstPart === 'am' ? 'day' : days.firstPart,
    lastPart: days.lastPart === 'pm' ? 'day' : days.lastPart,
  };
}

interface RequestProps {
  organization: string;
  workspace: string;
  data: LeaveData;
  initial?: RequestInitial;
  onClose(): void;
  onSaved(booking: Booking, person: LeavePerson): void;
}

export function RequestDialog(props: RequestProps) {
  const { language } = useI18n();
  return (
    <WordsProvider messages={leaveWords(language)} timeZone={props.data.zone}>
      <RequestForm {...props} />
    </WordsProvider>
  );
}

/** The leave a form changes. */
interface Change {
  booking: Booking;
  onChanged(booking: Booking): void;
  /** Somebody changed it since it was read: what the form shows isn't so any more. */
  onStale(): void;
  /** The leave's own page, for a caller that isn't there: what else can be done with it. */
  page?: string;
}

/** Leave's form for leave that is there: its type, days, halves and note. For what `fitsForm` says it can show. */
export function ChangeDialog(props: Omit<RequestProps, 'initial' | 'onSaved'> & Change) {
  const { booking, onChanged, onStale, page, ...form } = props;
  const { language } = useI18n();
  return (
    <WordsProvider messages={leaveWords(language)} timeZone={props.data.zone}>
      <RequestForm {...form} change={{ booking, onChanged, onStale, ...(page ? { page } : {}) }} onSaved={onChanged} />
    </WordsProvider>
  );
}

/**
 * Whether there is something to change, neither cancelled nor declined, and the form can show all of `booking`: one
 * person's, not repeating, and in days and halves of `zone`.
 */
export function fitsForm(booking: Booking, zone: string): boolean {
  if (booking.status !== 'requested' && booking.status !== 'confirmed') return false;
  if (booking.resources.length !== 1 || booking.series_id) return false;
  const span = spanOf(daysOf(booking.start, booking.end, zone), 'half_day', zone);
  return (
    Date.parse(span?.start ?? '') === Date.parse(booking.start) &&
    Date.parse(span?.end ?? '') === Date.parse(booking.end)
  );
}

const storedIn = (booking: Booking, zone: string): RequestInitial => ({
  typeId: booking.booking_type_id,
  days: daysOf(booking.start, booking.end, zone),
  note: booking.description ?? '',
  fields: booking.fields,
});

function RequestForm(props: RequestProps & { change?: Change }) {
  const { t, translator } = useI18n();
  const { library } = useClients();
  const { data, workspace, change: changing } = props;
  const before = changing?.booking;
  const initial = before ? storedIn(before, data.zone) : (props.initial ?? {});
  const open = openTypes(data.types);
  // Leave keeps its type, though nobody can ask for it any more.
  const types = data.types.filter((type) => open.includes(type) || type.id === before?.booking_type_id);
  const picksPerson = data.can.bookOthers && !changing;
  const whose = before?.resources[0]?.resource_id;
  const someoneElses = whose !== undefined && whose !== data.own?.id;
  const everyone = usePeople(workspace, picksPerson || someoneElses);
  const people = (everyone.data ?? []).filter((person) => person.activeUntil === null);
  const fromOthers = picksPerson && !data.own;
  const waits = fromOthers && everyone.data === undefined;
  const nobody = fromOthers && !waits && people.length === 0;
  const [typeId, setTypeId] = useState(
    types.some((type) => type.id === initial.typeId) ? (initial.typeId ?? '') : (types[0]?.id ?? ''),
  );
  const [personId, setPersonId] = useState(initial.personId ?? data.own?.id ?? '');
  const [days, setDays] = useState<Days>(initial.days ?? NO_DAYS);
  const [note, setNote] = useState(initial.note ?? '');
  const [values, setValues] = useState<Record<string, unknown>>(initial.fields ?? {});
  const [touched, setTouched] = useState(false);
  const fields = useRef<CustomFieldsHandle>(null);
  const content = useRef<HTMLDivElement>(null);
  const waited = useRef(waits);

  // What takes the waiting line's place takes the focus too, as a form that is there from the start does.
  useEffect(() => {
    if (waited.current && !waits && content.current) firstControl(content.current)?.focus();
    waited.current = waits;
  }, [waits]);

  const theirName = everyone.data?.find((item) => item.id === whose)?.name;
  const theirs = theirName ?? (everyone.loading ? undefined : t('app.names.unknown'));
  const type = types.find((item) => item.id === typeId);
  const defs = (type?.field_defs ?? []) as FieldDef[];
  const halves = type?.granularity === 'half_day';
  const person: LeavePerson | null =
    people.find((item) => item.id === personId) ?? (data.own?.id === personId ? data.own : null);
  // What nobody touched stays as it is stored, also where its type has no half days any more.
  const untouched =
    before && typeId === before.booking_type_id && JSON.stringify(days) === JSON.stringify(initial.days)
      ? { start: before.start, end: before.end }
      : null;
  const span = untouched ?? (type ? spanOf(days, type.granularity, data.zone) : null);

  const bodyWith = (given: Record<string, unknown>): BookingIn | null =>
    type && person && span
      ? ({
          booking_type_id: type.id,
          ...span,
          resources: [{ resource_id: person.id }],
          ...(defs.length > 0 ? { fields: given } : {}),
          ...(note.trim() ? { description: note.trim() } : {}),
          ...(person.userId === null ? { booked_for: null } : {}),
        } as BookingIn)
      : null;
  const retyped = typeId !== before?.booking_type_id;
  /** What differs from the stored leave; `given`: null where its fields stay as they are. */
  const changesWith = (given: Record<string, unknown> | null): BookingPatch | null => {
    if (!before || !type || !span) return null;
    const keys = new Set(defs.map((def) => def.key));
    return changedPatch(
      {
        ...storedDraft(before),
        bookingTypeId: type.id,
        start: new Date(span.start),
        end: new Date(span.end),
        fields: given ? Object.fromEntries(Object.entries(given).filter(([key]) => keys.has(key))) : before.fields,
        description: note === (before.description ?? '') ? before.description : note.trim(),
      },
      before,
    );
  };
  const check = useCheck(before ? changesWith(retyped || touched ? values : null) : bodyWith(values), before?.id);
  const status = check.answer?.status ?? (type?.approval === 'required' ? 'requested' : 'confirmed');

  const change = (next: Partial<Days>) => {
    const merged = { ...days, ...next };
    // The last day follows the first: a later first day never leaves an impossible span behind.
    if (next.first && (merged.last === '' || merged.last < next.first)) merged.last = next.first;
    setDays(tidy(merged));
  };
  const readFields = () => fields.current?.read() ?? {};
  const parts = (key: string, of: readonly Part[]) =>
    of.map((part) => ({ value: part, label: t(`app.leave.request.${key}.${part}`) }));

  async function save(changed: Change) {
    const body = changesWith(retyped || fields.current?.changed() ? readFields() : null);
    if (!body) throw formProblem([{ path: ['start'], code: 'app.leave.request.chooseDays' }]);
    if (Object.keys(body).length === 0) return props.onClose();
    const { id, version } = changed.booking;
    try {
      const params = { path: { booking_id: id }, header: { 'If-Match': `"${version}"` } };
      changed.onChanged(await unwrap(library.PATCH('/v1/bookings/{booking_id}', { params, body })));
    } catch (error) {
      const found = problemOf(error);
      if (found.handled || !stale(found.problem)) throw error;
      changed.onStale();
    }
  }

  async function submit() {
    if (changing) return save(changing);
    const missing = [
      ...(person ? [] : [{ path: ['resources'], code: 'app.leave.request.choosePerson' }]),
      ...(span ? [] : [{ path: ['start'], code: 'app.leave.request.chooseDays' }]),
    ];
    const body = bodyWith(readFields());
    if (missing.length > 0 || !body || !person) throw formProblem(missing);
    props.onSaved(await unwrap(library.POST('/v1/bookings', { body })), person);
  }

  // The way to try again stays while it does: it has the focus.
  const failed = useRef(false);
  if (everyone.problem) failed.current = true;

  // What the button that opens it says, on My leave and in the Team calendar.
  const named = typeId === initial.typeId ? initial.title : undefined;
  const title = changing
    ? t('app.leave.change.title')
    : (named ?? t(data.can.bookOthers ? 'app.leave.home.record' : 'app.leave.request.title'));
  const submitLabel = changing
    ? t('app.leave.change.submit')
    : (named ?? t(status === 'requested' ? 'app.leave.request.submit' : 'app.save'));
  const cancel = <Button onClick={props.onClose}>{t('app.cancel')}</Button>;
  return (
    <Dialog title={title} onClose={props.onClose}>
      <div ref={content}>
        {types.length === 0 ? (
          <Instead text={t('app.leave.request.noTypes')}>{cancel}</Instead>
        ) : waits ? (
          <Box sx={{ display: 'grid', gap: 2 }}>
            {everyone.problem ? (
              <Notice kind="error">{translator.formatProblem(everyone.problem)}</Notice>
            ) : (
              <Loaded loading problem={null} reload={everyone.reload}>
                {null}
              </Loaded>
            )}
            <Actions>
              {failed.current && (
                <Button key="again" variant="contained" color="primary" onClick={everyone.reload}>
                  {t('app.retry')}
                </Button>
              )}
              <Button key="cancel" onClick={props.onClose}>
                {t('app.cancel')}
              </Button>
            </Actions>
          </Box>
        ) : nobody ? (
          <Nobody organization={props.organization} onClose={props.onClose} />
        ) : (
          <Form
            onSubmit={submit}
            submit={submitLabel}
            actions={
              <>
                {cancel}
                {changing?.page && (
                  <Button variant="text" component={Link} to={changing.page}>
                    {t('app.leave.change.page')}
                  </Button>
                )}
              </>
            }
          >
            {initial.intro && <Notice kind="info">{initial.intro}</Notice>}
            {someoneElses && (
              // As high before the name is read, so that it moves nothing under it.
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, minHeight: 28, fontWeight: 600 }}>
                {theirName && (
                  <>
                    <PersonAvatar name={theirName} size={28} />
                    <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>{theirName}</Box>
                  </>
                )}
              </Box>
            )}
            <Pair>
              {picksPerson && (
                <PersonField
                  label={t('app.leave.request.for')}
                  people={people.length > 0 || !data.own ? people : [data.own]}
                  value={person ? personId : ''}
                  onChange={setPersonId}
                />
              )}
              <TypeField label={t('app.leave.request.type')} types={types} value={typeId} onChange={setTypeId} />
            </Pair>
            {(picksPerson || someoneElses) && (
              <Loaded loading={false} problem={everyone.problem} reload={everyone.reload}>
                {null}
              </Loaded>
            )}
            <Pair beside>
              <DayField
                name="start"
                label={t('app.leave.request.first')}
                value={days.first}
                onChange={(value) => change({ first: value })}
              />
              <DayField
                name="end"
                label={t('app.leave.request.last')}
                value={days.last}
                min={days.first || undefined}
                onChange={(value) => change({ last: value })}
              />
            </Pair>
            {halves && span !== null && days.first === days.last && (
              <PartField
                name="part"
                label={t('app.leave.request.part')}
                value={days.firstPart}
                onChange={(firstPart) => change({ firstPart })}
                options={parts('part', ['day', 'am', 'pm'])}
              />
            )}
            {halves && span !== null && days.first !== days.last && (
              <Pair>
                <PartField
                  name="first_part"
                  label={t('app.leave.request.firstPart')}
                  value={days.firstPart}
                  onChange={(firstPart) => change({ firstPart })}
                  options={parts('firstPart', ['day', 'pm'])}
                />
                <PartField
                  name="last_part"
                  label={t('app.leave.request.lastPart')}
                  value={days.lastPart}
                  onChange={(lastPart) => change({ lastPart })}
                  options={parts('lastPart', ['day', 'am'])}
                />
              </Pair>
            )}
            {defs.length > 0 && (
              // The editors keep their own values: what they hold is read again after each change.
              <CustomFields
                key={typeId}
                defs={defs}
                values={initial.fields ?? {}}
                name="fields"
                handle={fields}
                onChange={() => {
                  setTouched(true);
                  setValues(readFields());
                }}
              />
            )}
            <TextAreaField
              name="description"
              label={t('app.leave.request.note')}
              rows={2}
              maxLength={MAX_NOTE}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              {...(type?.privacy === 'private' ? {} : { hint: t('app.leave.request.notePublic') })}
            />
            <Summary
              check={check}
              data={data}
              chosen={span !== null && (person !== null || before !== undefined)}
              workspace={workspace}
              name={someoneElses ? theirs : person && person.id !== data.own?.id ? person.name : null}
              except={before?.id}
              again={before !== undefined && check.answer !== null && waitsAgain(before, check.answer)}
            />
          </Form>
        )}
      </div>
    </Dialog>
  );
}

/** Two fields side by side, one alone over the whole line; on a phone under each other, unless they stay `beside`. */
function Pair(props: { beside?: boolean; children: ReactNode }) {
  // Beside each other only where both can be read: on the narrowest phones even two days stand under each other.
  const columns = 'repeat(auto-fit, minmax(min(100%, 10rem), 1fr))';
  return (
    <Box
      sx={{
        display: 'grid',
        gap: 2,
        gridTemplateColumns: props.beside ? columns : { xs: 'minmax(0, 1fr)', sm: columns },
      }}
    >
      {props.children}
    </Box>
  );
}

/** Instead of the form: why there is none, and the ways on. */
function Instead(props: { text: string; id?: string; children: ReactNode }) {
  return (
    <Box sx={{ display: 'grid', gap: 2 }}>
      <Typography id={props.id}>{props.text}</Typography>
      <Actions>{props.children}</Actions>
    </Box>
  );
}

/** With nobody in People: why, read out with the control that takes the focus, and the way there. */
function Nobody(props: { organization: string; onClose(): void }) {
  const { t } = useI18n();
  const mayAdd = canWritePeople(useDirectory());
  const why = useId();
  return (
    <Instead text={t('app.leave.request.nobody')} id={why}>
      {mayAdd && (
        <Button
          variant="contained"
          color="primary"
          component={Link}
          to={`/o/${encodeURIComponent(props.organization)}/people/new`}
          aria-describedby={why}
        >
          {t('app.people.add')}
        </Button>
      )}
      <Button onClick={props.onClose} aria-describedby={mayAdd ? undefined : why}>
        {t('app.cancel')}
      </Button>
    </Instead>
  );
}

/**
 * "3 working days" with its number large. The parts are for the eye: the sentence is there whole for a screen reader.
 * One that doesn't begin with its number ("No working days") is only bold.
 */
function Counted(props: { sentence: string; number: string }) {
  const { sentence, number } = props;
  if (!sentence.startsWith(number)) return <Box sx={{ fontWeight: 600 }}>{sentence}</Box>;
  return (
    <div>
      <span className="visually-hidden">{sentence}</span>
      <Box aria-hidden="true" sx={{ display: 'flex', alignItems: 'baseline', gap: 0.75, fontWeight: 600 }}>
        <Box component="span" sx={{ fontSize: 26, lineHeight: 1, fontWeight: 650, letterSpacing: '-0.02em' }}>
          {number}
        </Box>
        <span>{sentence.slice(number.length).trim()}</span>
      </Box>
    </div>
  );
}

/**
 * What the check says: the working days large, what's left of each allowance beside them, and under it the rules'
 * warnings or why it would be refused. It keeps its room while it checks, so the buttons don't move. Each fact is also
 * there as one sentence, which a screen reader reads instead of the parts.
 */
function Summary(props: {
  check: Check;
  data: LeaveData;
  chosen: boolean;
  workspace: string;
  /** Whose leave it is; null for the reader's own, undefined until it's read. */
  name: string | null | undefined;
  /** The leave being changed. */
  except: string | undefined;
  /** Saving sends it back for approval. */
  again: boolean;
}) {
  const { t, tag, translator } = useI18n();
  const { answer, problem, checking } = props.check;
  const found = answer?.warnings ?? [];
  const planned = usePlanned(found.filter(isPlanned), { ...props, zone: props.data.zone });
  const days = answer?.working_time?.[0]?.days;
  const usage = answer?.usage ?? [];
  const lines = usage.flatMap((item) => {
    const quota = props.data.quotas.find((found) => found.id === item.quota_id);
    if (!quota) return [];
    // Leave across the end of the leave year uses two years' allowances: only then the line names the year.
    const split = usage.filter((other) => other.quota_id === item.quota_id).length > 1;
    const over = item.remaining < 0;
    const used = t('ui.form.uses', {
      name: quota.name,
      unit: quota.unit,
      amount: item.amount,
      ...(over ? {} : { remaining: item.remaining }),
      ...(split ? { period_start: item.period_start, period_end: item.period_end } : {}),
    });
    const left = t('app.leave.request.after', {
      amount: t('ui.balances.amount', { amount: item.remaining, unit: quota.unit }),
    });
    return [
      {
        key: `${item.quota_id} ${item.period_start}`,
        sentence: over ? t('app.leave.request.over', { used, over: -item.remaining }) : used,
        over,
        // What it uses is the number beside it: then only what is left is worth saying.
        short: !split && quota.unit === 'days' && item.amount === days ? { name: quota.name, left } : null,
      },
    ];
  });
  // A field not filled in yet is said when the form is sent, at the field.
  const early = problem?.errors?.length && problem.errors.every((item) => item.path.includes('fields'));
  const refusal = problem && !early ? translator.formatProblem(problem) : null;
  const fits = lines.filter((line) => !line.over);
  const known = days !== undefined || fits.length > 0;
  const warnings = [
    ...lines.filter((line) => line.over).map((line) => line.sentence),
    ...found.filter((warning) => !isPlanned(warning)).map((warning) => t(warning.code, warning.params)),
    ...planned,
  ];
  return (
    <Box role="status" aria-busy={checking || undefined} sx={{ display: 'grid', gap: 1 }}>
      {refusal === null && (known || checking || !props.chosen) && (
        <Box
          sx={{
            position: 'relative',
            overflow: 'hidden',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '4px 16px',
            minHeight: 68,
            px: 2,
            py: 1.5,
            borderRadius: '10px',
            bgcolor: 'action.hover',
          }}
        >
          {checking && (
            <LinearProgress aria-hidden="true" sx={{ position: 'absolute', inset: '0 0 auto', height: 2 }} />
          )}
          {!known && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, color: 'text.secondary', typography: 'body2' }}>
              <EventNoteOutlined fontSize="small" aria-hidden="true" />
              <span>{t(checking ? 'app.leave.request.checking' : 'app.leave.request.empty')}</span>
            </Box>
          )}
          {days !== undefined && (
            <Counted
              sentence={t('app.leave.request.days', { days })}
              number={new Intl.NumberFormat(tag).format(days)}
            />
          )}
          {fits.length > 0 && (
            <Box sx={{ typography: 'body2', color: 'text.secondary' }}>
              {fits.map((line) =>
                line.short ? (
                  <div key={line.key}>
                    <span className="visually-hidden">{line.sentence}</span>
                    <span aria-hidden="true">
                      {line.short.name}:{' '}
                      <Box component="span" sx={{ color: 'text.primary', fontWeight: 600 }}>
                        {line.short.left}
                      </Box>
                    </span>
                  </div>
                ) : (
                  <div key={line.key}>{line.sentence}</div>
                ),
              )}
            </Box>
          )}
        </Box>
      )}
      {warnings.map((text) => (
        <Said key={text} tone="warning" text={text} />
      ))}
      {refusal === null && props.again && <Said tone="info" text={t('ui.form.back_to_approval')} />}
      {refusal !== null && <Said tone="error" text={refusal} />}
    </Box>
  );
}

/** A rule's answer, in a line that is read out already: an alert of its own would say it twice. */
function Said(props: { tone: 'info' | 'warning' | 'error'; text: string }) {
  return (
    <Alert severity={props.tone} role="none" sx={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>
      {props.text}
    </Alert>
  );
}
