/**
 * A quota's grants, allowances and recompute. Grants and allowances are lists of entries,
 * each for one subject (a person, a resource or the whole workspace; `Subjects` names them), sorted by whose they are
 * and then by date, each edited in its row's place (only what changed is sent) and deleted after a question, and added
 * below. A grant's amount may be negative (a deduction, tagged so); an allowance's is 0 or more, and a second one for
 * a subject from the same date reads the app's sentence. A write a private booking type forbids says whose numbers
 * these are. Recompute counts the usage again for everyone or one subject, from a date or for all. Every change calls
 * `onChanged`, so the balances are read again.
 */
import Button from '@mui/material/Button';
import FormControl from '@mui/material/FormControl';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { Problem, Schemas } from '@open-scheduler/core';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { ApiProblem, problemOf, unwrap } from '../api/problems';
import type { PersonOut, QuotaOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { ConfirmButton } from '../ui/confirm-button';
import { DayField } from '../ui/day-field';
import { Empty } from '../ui/empty';
import { CheckboxField, Field, SelectField } from '../ui/field';
import { FieldTexts, useFieldParts } from '../ui/field-shell';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { ListCell, ListRow, ListTable } from '../ui/table';
import { Tag } from '../ui/tag';
import { Hint } from './hint';
import { focusAfterRow, RowActions, RowRefusal, rowIn, useFocusLater } from './list';
import { everyPage, PAGE } from './names';
import { formatAmount, formatDay } from './numbers';
import { PersonPicker } from './person-picker';
import type { Subjects } from './quota-subjects';
import { formProblem } from './refusal';
import { StatusLine } from './status-line';

type Grant = Schemas['QuotaGrantOut'];
type Allowance = Schemas['QuotaAllowanceOut'];
type Item = { path: string[]; code: string };

const text = (data: FormData, name: string) => String(data.get(name) ?? '').trim();

/** A number field's value, or a problem at it: required, and 0 or more unless `negative`. */
function amountOf(data: FormData, problems: Item[], negative: boolean): number {
  const value = text(data, 'amount');
  const amount = Number(value);
  if (value === '' || !Number.isFinite(amount) || (!negative && amount < 0)) {
    problems.push({ path: ['amount'], code: negative ? 'app.grants.amountInvalid' : 'app.quotas.allowanceInvalid' });
  }
  return amount;
}

function dayOf(data: FormData, name: string, problems: Item[]): string {
  const value = text(data, name);
  if (value === '') problems.push({ path: [name], code: 'app.grants.dateRequired' });
  return value;
}

/** The form for a new entry, under the list. */
const Adding = styled('div')({ display: 'grid', gap: 12, marginTop: 24 });

/** What a form's button did, under the form. */
const Said = styled('div')({ marginTop: 12 });

/** Whom an entry is for: a resource of the tree, a person picked by name, or (the whole workspace) nothing. */
export function SubjectField(props: { name: string; subjects: Subjects; disabled?: boolean }) {
  const { t } = useI18n();
  const parts = useFieldParts(props.name, undefined);
  const [picked, setPicked] = useState<PersonOut | null>(null);
  if (props.subjects.per === 'workspace') return null;
  if (props.subjects.per === 'resource') {
    return (
      <SelectField
        name={props.name}
        label={t('app.grants.resource')}
        options={[{ value: '', label: '' }, ...props.subjects.options]}
        defaultValue=""
        disabled={props.disabled}
      />
    );
  }
  // Whom one picks is an answer to the refusal, so it goes with the pick.
  const error = picked ? undefined : parts.error;
  return (
    <FormControl
      className="field"
      data-field={props.name}
      error={Boolean(error)}
      aria-invalid={error ? true : undefined}
      aria-describedby={error ? parts.errorId : undefined}
    >
      <PersonPicker label={t('app.grants.person')} onPick={setPicked} disabled={props.disabled} />
      <input type="hidden" name={props.name} value={picked?.id ?? ''} />
      {picked && (
        <Typography variant="body2" sx={{ mt: 0.5 }}>
          {t('app.assignments.picked')} <strong>{picked.display_name}</strong>
        </Typography>
      )}
      <FieldTexts parts={{ ...parts, error }} />
    </FormControl>
  );
}

interface Entry {
  id: string;
  subject: string;
  valid_from: string;
}

/** The parts Grants and Allowances differ in. */
interface EntryKind<T extends Entry> {
  caption: string;
  empty: string;
  deleteConfirm: string;
  /** What the status line says after an add, a save and a delete. */
  added: string;
  saved: string;
  deleted: string;
  addTitle: string;
  editTitle(name: string): string;
  columns: readonly { key: string; label: string; cell(entry: T): ReactNode }[];
  fields(entry: T | null, disabled: boolean): ReactNode;
  /** The body of a new entry (without its subject), or throws the form's problems. */
  bodyOf(data: FormData): Record<string, unknown>;
  /** What changed against `entry`. */
  patchOf(data: FormData, entry: T): Record<string, unknown>;
  read(signal: AbortSignal): Promise<T[]>;
  create(body: Record<string, unknown>): Promise<T>;
  update(id: string, body: Record<string, unknown>): Promise<T>;
  remove(id: string): Promise<void>;
  /** A refusal said the app's way (an allowance's duplicate date). */
  adjust?(error: unknown): unknown;
  /** Why an entry can't be edited or deleted here (a carried-over grant: the quota keeps it up to date), or null. */
  locked?(entry: T): string | null;
}

function Entries<T extends Entry>(props: {
  kind: EntryKind<T>;
  subjects: Subjects;
  privateType: boolean;
  disabled: boolean;
  onChanged(): void;
}) {
  const { t, translator } = useI18n();
  const { kind, subjects, disabled } = props;
  const read = useApi((signal) => kind.read(signal), [kind]);
  const [rows, setRows] = useState<T[] | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<{ id: string; problem: Problem } | null>(null);
  const [round, setRound] = useState(0);
  const [status, setStatus] = useState<string | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const later = useFocusLater();
  useEffect(() => {
    if (read.data) setRows(read.data);
  }, [read.data]);
  // After an edit is saved or cancelled: back to the row's Edit, where it began.
  const toEdit = (id: string) => () =>
    rowIn(area.current, id)?.querySelector<HTMLElement>('[data-action="edit"]')?.focus();
  const notes = props.privateType ? { forbidden: t('app.grants.forbiddenPrivate') } : undefined;
  const adjusted = async <R,>(work: Promise<R>): Promise<R> => {
    try {
      return await work;
    } catch (error) {
      throw kind.adjust ? kind.adjust(error) : error;
    }
  };

  const sorted = [...(rows ?? [])].sort(
    (a, b) =>
      subjects.name(a.subject).localeCompare(subjects.name(b.subject)) ||
      a.subject.localeCompare(b.subject) ||
      a.valid_from.localeCompare(b.valid_from),
  );

  const add = async (data: FormData) => {
    const problems: Item[] = [];
    const subject = text(data, 'subject');
    if (subjects.per !== 'workspace' && subject === '')
      problems.push({ path: ['subject'], code: 'app.grants.pickSubject' });
    let body: Record<string, unknown> = {};
    try {
      body = kind.bodyOf(data);
    } catch (error) {
      if (!(error instanceof ApiProblem) || problems.length === 0) throw error;
      throw new ApiProblem({
        ...error.problem,
        errors: [...(formProblem(problems).problem.errors ?? []), ...(error.problem.errors ?? [])],
      });
    }
    if (problems.length > 0) throw formProblem(problems);
    setStatus(null);
    const created = await adjusted(kind.create(subjects.per === 'workspace' ? body : { subject, ...body }));
    setRows((before) => [...(before ?? []), created]);
    setRound((value) => value + 1);
    setStatus(kind.added);
    // The form starts again, so the focus goes to what it says.
    later(() => statusLine.current?.focus());
    props.onChanged();
  };

  const save = async (data: FormData, entry: T) => {
    const changes = kind.patchOf(data, entry);
    setStatus(null);
    if (Object.keys(changes).length > 0) {
      const saved = await adjusted(kind.update(entry.id, changes));
      setRows((before) => (before ?? []).map((item) => (item.id === saved.id ? saved : item)));
      setStatus(kind.saved);
      props.onChanged();
    }
    setEditing(null);
    later(toEdit(entry.id));
  };

  const remove = async (entry: T) => {
    setRefusal(null);
    setStatus(null);
    const moveOn = focusAfterRow(rowIn(area.current, entry.id), statusLine.current);
    try {
      await kind.remove(entry.id);
    } catch (error) {
      const found = problemOf(error);
      if (found.handled) return;
      if (found.problem.status !== 404) {
        setRefusal({ id: entry.id, problem: found.problem });
        return;
      }
    }
    setRows((before) => (before ?? []).filter((item) => item.id !== entry.id));
    setStatus(kind.deleted);
    later(moveOn);
    props.onChanged();
  };

  const span = kind.columns.length + 2;
  return (
    <>
      <StatusLine ref={statusLine}>{status}</StatusLine>
      <Loaded loading={read.loading && !rows} problem={read.problem} reload={read.reload}>
        {rows && sorted.length === 0 && <Empty title={kind.empty} />}
        {sorted.length > 0 && (
          <div ref={area}>
            <ListTable
              label={kind.caption}
              columns={[
                t('app.quotas.subject'),
                ...kind.columns.map((column) => column.label),
                { label: t('app.admin.actions'), hidden: true },
              ]}
            >
              {sorted.map((entry) => {
                const name = subjects.name(entry.subject);
                if (editing === entry.id) {
                  return (
                    <ListRow key={entry.id} rowKey={entry.id}>
                      <ListCell span={span}>
                        <Form
                          label={kind.editTitle(name)}
                          onSubmit={(data) => save(data, entry)}
                          submit={t('app.save')}
                          disabled={disabled}
                          notes={notes}
                          actions={
                            <Button
                              onClick={() => {
                                setEditing(null);
                                later(toEdit(entry.id));
                              }}
                            >
                              {t('app.cancel')}
                            </Button>
                          }
                        >
                          {/* The row's name is gone with its cells. */}
                          <Typography variant="subtitle1" component="h3">
                            {kind.editTitle(name)}
                          </Typography>
                          {kind.fields(entry, disabled)}
                        </Form>
                      </ListCell>
                    </ListRow>
                  );
                }
                const locked = kind.locked?.(entry) ?? null;
                return (
                  <ListRow key={entry.id} rowKey={entry.id}>
                    <ListCell
                      label={t('app.quotas.subject')}
                      rowHeader
                      {...(subjects.found(entry.subject) ? {} : { title: entry.subject })}
                    >
                      {name}
                    </ListCell>
                    {kind.columns.map((column) => (
                      <ListCell key={column.key} label={column.label}>
                        {column.cell(entry)}
                      </ListCell>
                    ))}
                    <ListCell label={t('app.admin.actions')} actions>
                      <RowActions>
                        <Button
                          data-action="edit"
                          disabled={disabled || locked !== null}
                          onClick={() => setEditing(entry.id)}
                        >
                          {t('app.grants.editIt')}
                        </Button>
                        <ConfirmButton
                          label={t('app.delete')}
                          confirm={kind.deleteConfirm}
                          disabled={disabled || locked !== null}
                          onConfirm={() => void remove(entry)}
                        />
                      </RowActions>
                      {locked && <Hint>{locked}</Hint>}
                      {refusal?.id === entry.id && <RowRefusal>{translator.formatProblem(refusal.problem)}</RowRefusal>}
                    </ListCell>
                  </ListRow>
                );
              })}
            </ListTable>
          </div>
        )}
      </Loaded>
      <Adding>
        <Typography variant="h3">{kind.addTitle}</Typography>
        <Form
          key={round}
          label={kind.addTitle}
          onSubmit={add}
          submit={t('app.grants.addIt')}
          disabled={disabled}
          notes={notes}
        >
          <SubjectField name="subject" subjects={subjects} disabled={disabled} />
          {kind.fields(null, disabled)}
        </Form>
      </Adding>
    </>
  );
}

function useKinds(quota: QuotaOut) {
  const { t, tag } = useI18n();
  const { library } = useClients();
  const quotaId = quota.id;
  // Only a quota that pro-rates offers allowances that aren't.
  const proRates = Boolean(quota.pro_rate);
  // Carried grants are the quota's to keep right only while it carries over; then they're ordinary (spec §4.2).
  const carries = Boolean(quota.carry_over);
  return useMemo(() => {
    const grants: EntryKind<Grant> = {
      caption: t('app.grants.title'),
      empty: t('app.grants.none'),
      deleteConfirm: t('app.grants.deleteConfirm'),
      added: t('app.grants.added'),
      saved: t('app.grants.saved'),
      deleted: t('app.grants.deleted'),
      addTitle: t('app.grants.add'),
      editTitle: (name) => t('app.grants.edit', { name }),
      columns: [
        {
          key: 'amount',
          label: t('app.grants.amount'),
          cell: (grant) =>
            grant.amount < 0 ? (
              <>
                {formatAmount(grant.amount, tag)} <Tag>{t('app.grants.deduction')}</Tag>
              </>
            ) : (
              formatAmount(grant.amount, tag)
            ),
        },
        { key: 'from', label: t('app.grants.validFrom'), cell: (grant) => formatDay(grant.valid_from, tag) },
        {
          key: 'until',
          label: t('app.grants.until'),
          cell: (grant) => (grant.valid_until ? formatDay(grant.valid_until, tag) : t('app.grants.noEnd')),
        },
        {
          key: 'note',
          label: t('app.grants.note'),
          cell: (grant) =>
            grant.carried_from ? (
              <>
                <Tag>{t('app.grants.carried')}</Tag> {grant.note ?? ''}
              </>
            ) : (
              (grant.note ?? '')
            ),
        },
      ],
      locked: (grant) => (carries && grant.carried_from ? t('app.grants.carriedLocked') : null),
      fields: (grant, disabled) => (
        <>
          <Field
            name="amount"
            label={t('app.grants.amount')}
            hint={t('app.grants.amountHint')}
            type="number"
            step="any"
            inputMode="decimal"
            defaultValue={grant?.amount ?? ''}
            disabled={disabled}
          />
          <DayField
            name="valid_from"
            label={t('app.grants.validFrom')}
            required
            defaultValue={grant?.valid_from ?? ''}
            disabled={disabled}
          />
          <DayField
            name="valid_until"
            label={t('app.grants.until')}
            defaultValue={grant?.valid_until ?? ''}
            disabled={disabled}
          />
          <Field name="note" label={t('app.grants.note')} defaultValue={grant?.note ?? ''} disabled={disabled} />
        </>
      ),
      bodyOf: (data) => {
        const problems: Item[] = [];
        const amount = amountOf(data, problems, true);
        const validFrom = dayOf(data, 'valid_from', problems);
        if (problems.length > 0) throw formProblem(problems);
        return {
          amount,
          valid_from: validFrom,
          valid_until: text(data, 'valid_until') || null,
          note: text(data, 'note') || null,
        };
      },
      patchOf: (data, grant) => {
        const problems: Item[] = [];
        const amount = amountOf(data, problems, true);
        const validFrom = dayOf(data, 'valid_from', problems);
        if (problems.length > 0) throw formProblem(problems);
        const changes: Record<string, unknown> = {};
        if (amount !== grant.amount) changes.amount = amount;
        if (validFrom !== grant.valid_from) changes.valid_from = validFrom;
        const until = text(data, 'valid_until') || null;
        if (until !== grant.valid_until) changes.valid_until = until;
        const note = text(data, 'note') || null;
        if (note !== grant.note) changes.note = note;
        return changes;
      },
      read: async (signal) =>
        (
          await everyPage((cursor) =>
            unwrap(
              library.GET('/v1/quotas/{quota_id}/grants', {
                params: { path: { quota_id: quotaId }, query: { limit: PAGE, ...(cursor ? { cursor } : {}) } },
                signal,
              }),
            ),
          )
        ).items,
      create: (body) =>
        unwrap(
          library.POST('/v1/quotas/{quota_id}/grants', {
            params: { path: { quota_id: quotaId } },
            body: body as Schemas['QuotaGrantIn'],
          }),
        ),
      update: (id, body) =>
        unwrap(library.PATCH('/v1/quota-grants/{grant_id}', { params: { path: { grant_id: id } }, body })),
      remove: async (id) => {
        await unwrap(library.DELETE('/v1/quota-grants/{grant_id}', { params: { path: { grant_id: id } } }));
      },
    };
    const allowances: EntryKind<Allowance> = {
      caption: t('app.allowances.title'),
      empty: t('app.allowances.none'),
      deleteConfirm: t('app.allowances.deleteConfirm'),
      added: t('app.allowances.added'),
      saved: t('app.allowances.saved'),
      deleted: t('app.allowances.deleted'),
      addTitle: t('app.allowances.add'),
      editTitle: (name) => t('app.allowances.edit', { name }),
      columns: [
        {
          key: 'amount',
          label: t('app.grants.amount'),
          cell: (item) =>
            item.pro_rate === false ? (
              <>
                {formatAmount(item.amount, tag)} <Tag>{t('app.allowances.notProRated')}</Tag>
              </>
            ) : (
              formatAmount(item.amount, tag)
            ),
        },
        { key: 'from', label: t('app.allowances.from'), cell: (item) => formatDay(item.valid_from, tag) },
      ],
      fields: (item, disabled) => (
        <>
          <Field
            name="amount"
            label={t('app.grants.amount')}
            type="number"
            min="0"
            step="any"
            inputMode="decimal"
            defaultValue={item?.amount ?? ''}
            disabled={disabled}
          />
          <DayField
            name="valid_from"
            label={t('app.allowances.from')}
            hint={t('app.allowances.fromHint')}
            required
            defaultValue={item?.valid_from ?? ''}
            disabled={disabled}
          />
          {proRates && (
            <CheckboxField
              name="no_pro_rate"
              label={t('app.allowances.noProRate')}
              hint={t('app.allowances.noProRateHint')}
              defaultChecked={item?.pro_rate === false}
              disabled={disabled}
            />
          )}
        </>
      ),
      bodyOf: (data) => {
        const problems: Item[] = [];
        const amount = amountOf(data, problems, false);
        const validFrom = dayOf(data, 'valid_from', problems);
        if (problems.length > 0) throw formProblem(problems);
        return {
          amount,
          valid_from: validFrom,
          ...(proRates && data.get('no_pro_rate') === 'on' ? { pro_rate: false } : {}),
        };
      },
      patchOf: (data, item) => {
        const problems: Item[] = [];
        const amount = amountOf(data, problems, false);
        const validFrom = dayOf(data, 'valid_from', problems);
        if (problems.length > 0) throw formProblem(problems);
        const changes: Record<string, unknown> = {};
        if (amount !== item.amount) changes.amount = amount;
        if (validFrom !== item.valid_from) changes.valid_from = validFrom;
        const proRate = data.get('no_pro_rate') !== 'on';
        if (proRates && proRate !== (item.pro_rate ?? true)) changes.pro_rate = proRate;
        return changes;
      },
      read: async (signal) =>
        (
          await everyPage((cursor) =>
            unwrap(
              library.GET('/v1/quotas/{quota_id}/allowances', {
                params: { path: { quota_id: quotaId }, query: { limit: PAGE, ...(cursor ? { cursor } : {}) } },
                signal,
              }),
            ),
          )
        ).items,
      create: (body) =>
        unwrap(
          library.POST('/v1/quotas/{quota_id}/allowances', {
            params: { path: { quota_id: quotaId } },
            body: body as Schemas['QuotaAllowanceIn'],
          }),
        ),
      update: (id, body) =>
        unwrap(library.PATCH('/v1/quota-allowances/{allowance_id}', { params: { path: { allowance_id: id } }, body })),
      remove: async (id) => {
        await unwrap(library.DELETE('/v1/quota-allowances/{allowance_id}', { params: { path: { allowance_id: id } } }));
      },
      adjust: (error) => {
        if (!(error instanceof ApiProblem)) return error;
        const duplicate = (item: NonNullable<Problem['errors']>[number]) =>
          item.code === 'value.invalid' && item.params?.reason === 'duplicate' && item.path?.[0] === 'valid_from';
        const errors = error.problem.errors;
        if (!errors?.some(duplicate)) return error;
        return new ApiProblem(
          {
            ...error.problem,
            errors: errors.map((item) =>
              duplicate(item) ? { ...item, code: 'app.allowances.duplicate', params: {} } : item,
            ),
          },
          error.handled,
        );
      },
    };
    return { grants, allowances };
  }, [t, tag, library, quotaId, proRates, carries]);
}

type SectionProps = {
  quota: QuotaOut;
  subjects: Subjects;
  privateType: boolean;
  disabled: boolean;
  onChanged(): void;
};

export function Grants(props: SectionProps) {
  const { grants } = useKinds(props.quota);
  return <Entries kind={grants} {...props} />;
}

export function Allowances(props: SectionProps) {
  const { allowances } = useKinds(props.quota);
  return <Entries kind={allowances} {...props} />;
}

export function Recompute(props: { quota: QuotaOut; subjects: Subjects; disabled: boolean; onChanged?(): void }) {
  const { t } = useI18n();
  const { library } = useClients();
  const [whose, setWhose] = useState('');
  const [done, setDone] = useState<string | null>(null);
  const per = props.subjects.per;

  const recompute = async (data: FormData) => {
    setDone(null);
    const subject = text(data, 'subject');
    if (whose === 'one' && subject === '') throw formProblem([{ path: ['subject'], code: 'app.grants.pickSubject' }]);
    const from = text(data, 'from');
    const answer = await unwrap(
      library.POST('/v1/quotas/{quota_id}/recompute', {
        params: { path: { quota_id: props.quota.id } },
        body: { ...(whose === 'one' ? { subject } : {}), ...(from ? { from } : {}) },
      }),
    );
    setDone(t('app.recompute.done', { count: answer.bookings }));
    props.onChanged?.();
  };

  return (
    <>
      <Form
        label={t('app.recompute.title')}
        onSubmit={recompute}
        submit={t('app.recompute.run')}
        disabled={props.disabled}
      >
        <Hint>{t('app.recompute.hint')}</Hint>
        {per !== 'workspace' && (
          <SelectField
            name="whose"
            label={t('app.quotas.subject')}
            options={[
              { value: '', label: t('app.recompute.everyone') },
              { value: 'one', label: t(`app.recompute.one.${per}`) },
            ]}
            value={whose}
            onChange={setWhose}
            disabled={props.disabled}
          />
        )}
        {whose === 'one' && <SubjectField name="subject" subjects={props.subjects} disabled={props.disabled} />}
        <DayField
          name="from"
          label={t('app.allowances.from')}
          hint={t('app.recompute.fromHint')}
          disabled={props.disabled}
        />
      </Form>
      <Said>
        <StatusLine>{done}</StatusLine>
      </Said>
    </>
  );
}

/**
 * "Carry over now": carries the period that contains a day (empty: the one before the current
 * one) over at once, people added since too with "Include people added later" (`force`), and says what it made.
 */
export function CarryOverNow(props: { quota: QuotaOut; disabled: boolean; onChanged?(): void }) {
  const { t } = useI18n();
  const { library } = useClients();
  const [done, setDone] = useState<string | null>(null);

  const run = async (data: FormData) => {
    setDone(null);
    const period = text(data, 'period');
    const answer = await unwrap(
      library.POST('/v1/quotas/{quota_id}/carry-over', {
        params: { path: { quota_id: props.quota.id } },
        body: { ...(period ? { period } : {}), force: data.get('force') === 'on' },
      }),
    );
    setDone(t('app.carryOver.done', { created: answer.created, updated: answer.updated, unchanged: answer.unchanged }));
    props.onChanged?.();
  };

  return (
    <>
      <Form label={t('app.carryOver.title')} onSubmit={run} submit={t('app.carryOver.run')} disabled={props.disabled}>
        <Hint>{t('app.carryOver.hint')}</Hint>
        <DayField
          name="period"
          label={t('app.carryOver.period')}
          hint={t('app.carryOver.periodHint')}
          disabled={props.disabled}
        />
        <CheckboxField
          name="force"
          label={t('app.carryOver.force')}
          hint={t('app.carryOver.forceHint')}
          disabled={props.disabled}
        />
      </Form>
      <Said>
        <StatusLine>{done}</StatusLine>
      </Said>
    </>
  );
}
