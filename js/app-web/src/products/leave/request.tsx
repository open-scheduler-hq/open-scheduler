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
 */
import { type Booking, type FieldDef, openTypes, type Translator } from '@open-scheduler/core';
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { CustomFields, type CustomFieldsHandle } from '../../admin/custom-fields';
import { formProblem } from '../../admin/refusal';
import { unwrap } from '../../api/problems';
import { useApi } from '../../api/use-api';
import { useI18n, WordsProvider } from '../../i18n/provider';
import { canWritePeople, useDirectory } from '../../people/directory';
import { useClients } from '../../session/session';
import { Dialog } from '../../ui/dialog';
import { Field, SelectField, TextAreaField } from '../../ui/field';
import { Form } from '../../ui/form';
import { Loaded } from '../../ui/loaded';
import { type LeaveData, type LeavePerson, readPeople } from './data';
import { type Days, type Part, spanOf } from './dates';
import { type BookingIn, type Check, useCheck } from './use-check';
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
}

const NO_DAYS: Days = { first: '', last: '', firstPart: 'day', lastPart: 'day' };
const MAX_NOTE = 2000;

/** What a page says once leave is saved: "Requested.", or for whom, when it isn't the person's own. */
export function savedText(t: Translator['t'], booking: Booking, person: LeavePerson, own: LeavePerson | null): string {
  const requested = booking.status === 'requested';
  if (person.id === own?.id) return t(requested ? 'app.leave.home.requested' : 'app.leave.home.saved');
  return t(requested ? 'app.leave.home.requestedFor' : 'app.leave.home.recordedFor', { name: person.name });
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

function RequestForm(props: RequestProps) {
  const { t } = useI18n();
  const { library } = useClients();
  const { data, workspace, initial = {} } = props;
  const types = openTypes(data.types);
  const everyone = useApi(
    (signal) => (data.can.bookOthers ? readPeople(library, workspace, signal) : Promise.resolve([])),
    [library, workspace, data.can.bookOthers],
  );
  const people = (everyone.data ?? []).filter((person) => person.activeUntil === null);
  const fromOthers = data.can.bookOthers && !data.own;
  const waits = fromOthers && everyone.data === undefined;
  const nobody = fromOthers && !waits && people.length === 0;
  const [typeId, setTypeId] = useState(
    types.some((type) => type.id === initial.typeId) ? (initial.typeId ?? '') : (types[0]?.id ?? ''),
  );
  const [personId, setPersonId] = useState(initial.personId ?? data.own?.id ?? '');
  const [days, setDays] = useState<Days>(initial.days ?? NO_DAYS);
  const [note, setNote] = useState(initial.note ?? '');
  const [values, setValues] = useState<Record<string, unknown>>(initial.fields ?? {});
  const fields = useRef<CustomFieldsHandle>(null);
  const content = useRef<HTMLDivElement>(null);
  const waited = useRef(waits);

  // What takes the waiting line's place takes the focus too, as a form that is there from the start does.
  useEffect(() => {
    if (waited.current && !waits) content.current?.querySelector<HTMLElement>('select, a, button')?.focus();
    waited.current = waits;
  }, [waits]);

  const type = types.find((item) => item.id === typeId);
  const defs = (type?.field_defs ?? []) as FieldDef[];
  const halves = type?.granularity === 'half_day';
  const person: LeavePerson | null =
    people.find((item) => item.id === personId) ?? (data.own?.id === personId ? data.own : null);
  const span = type ? spanOf(days, type.granularity, data.zone) : null;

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
  const check = useCheck(bodyWith(values));
  const status = check.answer?.status ?? (type?.approval === 'required' ? 'requested' : 'confirmed');

  const change = (next: Partial<Days>) => {
    const merged = { ...days, ...next };
    // The last day follows the first: a later first day never leaves an impossible span behind.
    if (next.first && (merged.last === '' || merged.last < next.first)) merged.last = next.first;
    setDays(tidy(merged));
  };
  const parts = (key: string, of: readonly Part[]) =>
    of.map((part) => ({ value: part, label: t(`app.leave.request.${key}.${part}`) }));

  async function submit() {
    const missing = [
      ...(person ? [] : [{ path: ['resources'], code: 'app.leave.request.choosePerson' }]),
      ...(span ? [] : [{ path: ['start'], code: 'app.leave.request.chooseDays' }]),
    ];
    const body = bodyWith(fields.current?.read() ?? {});
    if (missing.length > 0 || !body || !person) throw formProblem(missing);
    props.onSaved(await unwrap(library.POST('/v1/bookings', { body })), person);
  }

  // What the button that opens it says, on My leave and in the Team calendar.
  const title = t(data.can.bookOthers ? 'app.leave.home.record' : 'app.leave.request.title');
  return (
    <Dialog title={title} onClose={props.onClose} className="leave-request">
      <div ref={content}>
        {types.length === 0 ? (
          <>
            <p>{t('app.leave.request.noTypes')}</p>
            <button type="button" className="button" onClick={props.onClose}>
              {t('app.cancel')}
            </button>
          </>
        ) : waits ? (
          <>
            <Loaded loading={everyone.loading} problem={everyone.problem} reload={everyone.reload}>
              {null}
            </Loaded>
            <button type="button" className="button" onClick={props.onClose}>
              {t('app.cancel')}
            </button>
          </>
        ) : nobody ? (
          <Nobody organization={props.organization} onClose={props.onClose} />
        ) : (
          <Form
            onSubmit={submit}
            submit={status === 'requested' ? t('app.leave.request.submit') : t('app.save')}
            actions={
              <button type="button" className="button" onClick={props.onClose}>
                {t('app.cancel')}
              </button>
            }
          >
            {initial.intro && <p className="leave-request-intro">{initial.intro}</p>}
            {data.can.bookOthers && (
              <>
                <SelectField
                  name="resources"
                  label={t('app.leave.request.for')}
                  value={person ? personId : ''}
                  onChange={(event) => setPersonId(event.target.value)}
                  options={[
                    ...(person ? [] : [{ value: '', label: t('app.leave.request.choose') }]),
                    ...(people.length > 0 || !data.own ? people : [data.own]).map((item) => ({
                      value: item.id,
                      label: item.name,
                    })),
                  ]}
                />
                <Loaded loading={false} problem={everyone.problem} reload={everyone.reload}>
                  {null}
                </Loaded>
              </>
            )}
            <SelectField
              name="booking_type_id"
              label={t('app.leave.request.type')}
              value={typeId}
              onChange={(event) => setTypeId(event.target.value)}
              options={types.map((item) => ({ value: item.id, label: item.name }))}
            />
            <div className="leave-request-days">
              <Field
                name="start"
                type="date"
                label={t('app.leave.request.first')}
                value={days.first}
                onChange={(event) => change({ first: event.target.value })}
              />
              <Field
                name="end"
                type="date"
                label={t('app.leave.request.last')}
                value={days.last}
                min={days.first || undefined}
                onChange={(event) => change({ last: event.target.value })}
              />
              {halves && span !== null && days.first === days.last && (
                <SelectField
                  name="part"
                  label={t('app.leave.request.part')}
                  value={days.firstPart}
                  onChange={(event) => change({ firstPart: event.target.value as Part })}
                  options={parts('part', ['day', 'am', 'pm'])}
                />
              )}
              {halves && span !== null && days.first !== days.last && (
                <>
                  <SelectField
                    name="first_part"
                    label={t('app.leave.request.firstPart')}
                    value={days.firstPart}
                    onChange={(event) => change({ firstPart: event.target.value as Part })}
                    options={parts('firstPart', ['day', 'pm'])}
                  />
                  <SelectField
                    name="last_part"
                    label={t('app.leave.request.lastPart')}
                    value={days.lastPart}
                    onChange={(event) => change({ lastPart: event.target.value as Part })}
                    options={parts('lastPart', ['day', 'am'])}
                  />
                </>
              )}
            </div>
            {defs.length > 0 && (
              // The editors keep their own values: what they hold is read again after each change.
              <div
                onInput={() => setValues(fields.current?.read() ?? {})}
                onChange={() => setValues(fields.current?.read() ?? {})}
              >
                <CustomFields key={typeId} defs={defs} values={initial.fields ?? {}} name="fields" handle={fields} />
              </div>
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
            <CheckLines check={check} data={data} />
          </Form>
        )}
      </div>
    </Dialog>
  );
}

/** Instead of the form with nobody in People: why, read out with the control that takes the focus, and the way on. */
function Nobody(props: { organization: string; onClose(): void }) {
  const { t } = useI18n();
  const mayAdd = canWritePeople(useDirectory());
  const why = useId();
  return (
    <>
      <p id={why}>{t('app.leave.request.nobody')}</p>
      <div className="actions">
        {mayAdd && (
          <Link
            className="button primary"
            to={`/o/${encodeURIComponent(props.organization)}/people/new`}
            aria-describedby={why}
          >
            {t('app.people.add')}
          </Link>
        )}
        <button type="button" className="button" onClick={props.onClose} aria-describedby={mayAdd ? undefined : why}>
          {t('app.cancel')}
        </button>
      </div>
    </>
  );
}

/** What the check says: the working days, each allowance, the warnings, or why it would be refused. */
function CheckLines(props: { check: Check; data: LeaveData }) {
  const { t, translator } = useI18n();
  const { answer, problem, checking } = props.check;
  const lines: { text: string; tone: 'info' | 'warning' | 'error' }[] = [];
  if (answer) {
    const days = answer.working_time?.[0]?.days;
    if (days !== undefined) lines.push({ text: t('app.leave.request.days', { days }), tone: 'info' });
    const usage = answer.usage ?? [];
    for (const item of usage) {
      const quota = props.data.quotas.find((found) => found.id === item.quota_id);
      if (!quota) continue;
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
      if (over) lines.push({ text: t('app.leave.request.over', { used, over: -item.remaining }), tone: 'warning' });
      else lines.push({ text: used, tone: 'info' });
    }
    for (const warning of answer.warnings ?? []) lines.push({ text: t(warning.code, warning.params), tone: 'warning' });
  }
  // A field not filled in yet is said when the form is sent, at the field.
  const early = problem?.errors?.length && problem.errors.every((item) => item.path.includes('fields'));
  if (problem && !early) {
    for (const text of translator.formatProblem(problem).split('\n')) lines.push({ text, tone: 'error' });
  }
  return (
    <div className="leave-check" role="status" aria-busy={checking || undefined}>
      {checking && lines.length === 0 && (
        <p className="leave-check-line field-hint">{t('app.leave.request.checking')}</p>
      )}
      {lines.map((line) => (
        <p key={line.text} className={`leave-check-line leave-check-${line.tone}`}>
          {line.text}
        </p>
      ))}
    </div>
  );
}
