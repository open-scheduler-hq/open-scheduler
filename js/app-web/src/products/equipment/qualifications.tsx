/**
 * Qualifications (M10 spec §6.2, §6.3), for Equipment's admins: who may use what, until when. Those ending in the next
 * 30 days first, then the other current ones (each once, with its actions), each soonest to end first, 100 a page; the
 * ended ones too on request, marked by Equipment's day. Filtered by person, category or item, in the address
 * (`?user=&target=&ended=1`), so a link can show one. A qualification is given to an account for a whole category or
 * one item, with an optional last day (a date, shown as the date it is); its last day is changed, or it is removed
 * after one question. Bookings ahead that it then no longer covers stay: the page says how many.
 */
import { principalSource } from '@open-scheduler/core';
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { AdminList, RowActions } from '../../admin/list';
import { formatDay } from '../../admin/numbers';
import { PersonPicker } from '../../admin/person-picker';
import { formProblem } from '../../admin/refusal';
import { ApiProblem, unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import type { PersonOut } from '../../api/types';
import { type PagedState, usePaged } from '../../api/use-paged';
import { useI18n } from '../../i18n/provider';
import { useWorkspaceToday } from '../../pages/workspace-today';
import { useClients } from '../../session/session';
import { ConfirmButton } from '../../ui/confirm-button';
import { Dialog } from '../../ui/dialog';
import { Field, FieldGroup, SelectField } from '../../ui/field';
import { Form } from '../../ui/form';
import { Loaded, ShowMore } from '../../ui/loaded';
import { Page } from '../../ui/page';
import type { BuiltinPageProps } from '../builtin';
import { type SectionStatus, useStatus } from '../leave/section';
import { InEquipmentZone } from './book';
import { type EquipmentData, useEquipment } from './data';
import { type EquipmentItem, useEquipmentTree } from './tree';

type Qualification = components['schemas']['QualificationOut'];

const LIST = '/v1/plugins/products/equipment/qualifications';
const ONE = '/v1/plugins/products/equipment/qualifications/{qualification_id}';
/** How many a page reads. */
const PAGE = 100;
/** "Ending soon": from today to this many days ahead. */
const SOON_DAYS = 30;
/** How many items a search shows. */
const FOUND = 8;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const EXISTS = 'products.qualification_exists';

export function QualificationsPage(props: BuiltinPageProps) {
  const equipment = useEquipment(props.workspace);
  return (
    <Page title={props.title}>
      <Loaded loading={equipment.loading && !equipment.data} problem={equipment.problem} reload={equipment.reload}>
        {equipment.data && (
          <InEquipmentZone zone={equipment.data.zone}>
            <WithItems workspace={props.workspace} data={equipment.data} />
          </InEquipmentZone>
        )}
      </Loaded>
    </Page>
  );
}

/** The items by id, for naming them and finding one. */
function WithItems(props: { workspace: string; data: EquipmentData }) {
  const tree = useEquipmentTree(props.workspace, props.data);
  return (
    <Loaded loading={tree.loading && !tree.data} problem={tree.problem} reload={tree.reload}>
      {tree.data && <Qualifications data={props.data} items={tree.data.items} />}
    </Loaded>
  );
}

interface Filters {
  user: string | null;
  target: string | null;
  ended: boolean;
}

/** The address's query for `filters`, in this order: `user`, `target`, `ended`. */
function filterQuery(filters: Filters): URLSearchParams {
  const query = new URLSearchParams();
  if (filters.user) query.set('user', filters.user);
  if (filters.target) query.set('target', filters.target);
  if (filters.ended) query.set('ended', '1');
  return query;
}

function useFilters(): [Filters, (change: Partial<Filters>) => void] {
  const [search, setSearch] = useSearchParams();
  const filters: Filters = {
    user: search.get('user') || null,
    target: search.get('target') || null,
    ended: search.get('ended') === '1',
  };
  return [filters, (change) => setSearch(filterQuery({ ...filters, ...change }), { replace: true })];
}

const FORMER = Symbol('former');
const UNREAD = Symbol('unread');
type Named = string | typeof FORMER | typeof UNREAD;

/**
 * The names of the accounts `ids`, through the core's principals lookup (M8 spec §2.1), each read once; one the host
 * no longer knows is a former member, and those it couldn't read (it can't name people) stay unknown.
 */
function usePeopleNames(ids: readonly string[]) {
  const { library } = useClients();
  const [named, setNamed] = useState<ReadonlyMap<string, Named>>(() => new Map());
  const key = [...new Set(ids)]
    .filter((id) => !named.has(id))
    .sort()
    .join('\n');
  useEffect(() => {
    if (key === '') return;
    const wanted = key.split('\n');
    let live = true;
    const settle = (name: (id: string) => Named) =>
      setNamed((before) => new Map([...before, ...wanted.map((id) => [id, name(id)] as const)]));
    principalSource(library)
      .name(wanted.map((id) => `user:${id}`))
      .then(
        (found) => {
          if (!live) return;
          const known = new Map(
            found.filter((one) => one.kind === 'user' && one.known).map((one) => [one.id, one.name]),
          );
          settle((id) => known.get(id) ?? FORMER);
        },
        () => {
          if (live) settle(() => UNREAD);
        },
      );
    return () => {
      live = false;
    };
  }, [library, key]);
  return {
    named,
    remember: (person: PersonOut) => setNamed((before) => new Map(before).set(person.id, person.display_name)),
  };
}

function Qualifications(props: { data: EquipmentData; items: ReadonlyMap<string, EquipmentItem> }) {
  const { t } = useI18n();
  const { products } = useClients();
  const { data, items } = props;
  const [filters, setFilters] = useFilters();
  const today = useWorkspaceToday(data.zone);
  const status = useStatus();
  const [round, setRound] = useState(0);
  const [giving, setGiving] = useState(false);
  const [editing, setEditing] = useState<Qualification | null>(null);

  const read = (extra: { expiring_days?: number; current?: boolean }) => (cursor: string | null, signal: AbortSignal) =>
    unwrap(
      products.GET(LIST, {
        params: {
          query: {
            ...extra,
            limit: PAGE,
            ...(filters.user ? { user_id: filters.user } : {}),
            ...(filters.target ? { target_id: filters.target } : {}),
            ...(cursor ? { cursor } : {}),
          },
        },
        signal,
      }),
    );
  const rowKey = (row: Qualification) => row.id;
  const soon = usePaged(read({ expiring_days: SOON_DAYS }), [products, filters.user, filters.target, round], rowKey);
  const all = usePaged(
    read(filters.ended ? {} : { current: true }),
    [products, filters.user, filters.target, filters.ended, round],
    rowKey,
  );
  // Those ending soon are shown above with their actions, so not again in the list of all.
  const above = new Set((soon.items ?? []).map((row) => row.id));
  const others: PagedState<Qualification> =
    soon.items && all.items ? { ...all, items: all.items.filter((row) => !above.has(row.id)) } : all;
  const allAbove = others.items?.length === 0 && (all.items?.length ?? 0) > 0;
  const shown = [...(soon.items ?? []), ...(all.items ?? [])].map((row) => row.user_id);
  const names = usePeopleNames(filters.user ? [...shown, filters.user] : shown);

  const personOf = (id: string): string => {
    const name = names.named.get(id);
    if (name === FORMER) return t('app.names.formerMember');
    if (name === UNREAD) return t('app.names.unknown');
    return name ?? '';
  };
  const categoryName = (id: string) => data.allCategories.find((category) => category.id === id)?.name ?? null;
  /** What it is for, as a sentence names it: the item's or the category's name. */
  const whatOf = (row: Pick<Qualification, 'target_kind' | 'target_id'>): string =>
    (row.target_kind === 'category' ? categoryName(row.target_id) : items.get(row.target_id)?.name) ??
    t('app.equipment.qualifications.gone');
  /** The sentence after a change: what was done, and the bookings ahead that it no longer covers. */
  const after = (done: string, row: Qualification, left: number) =>
    left > 0
      ? `${done} ${t('app.equipment.qualifications.notCovered', { count: left, name: personOf(row.user_id) })}`
      : done;
  const changed = (text: string) => {
    status.say(text, true);
    setRound((value) => value + 1);
  };

  const remove = async (row: Qualification) => {
    status.say(null);
    try {
      const left = await unwrap(products.DELETE(ONE, { params: { path: { qualification_id: row.id } } }));
      changed(after(t('app.equipment.qualifications.removed'), row, left.future_bookings));
    } catch (error) {
      status.refuse(error);
      setRound((value) => value + 1);
    }
  };

  const list = (state: PagedState<Qualification>, title: string, empty: string) => (
    <QualificationList
      title={title}
      state={state}
      empty={empty}
      columns={{
        person: (row) => personOf(row.user_id),
        what: (row) => <What row={row} items={items} categoryName={categoryName} />,
        until: (row) => <Until row={row} today={today} />,
      }}
      // Until the person's name is read, nothing could say whose qualification it is: the actions wait for it.
      actions={(row) => (
        <RowActions>
          <button
            key="change"
            type="button"
            className="button"
            disabled={!names.named.has(row.user_id)}
            onClick={() => setEditing(row)}
          >
            {t('app.equipment.qualifications.change')}
          </button>
          <ConfirmButton
            key="remove"
            label={t('app.equipment.qualifications.remove')}
            disabled={!names.named.has(row.user_id)}
            confirm={t('app.equipment.qualifications.removeConfirm')}
            question={t('app.equipment.qualifications.removeQuestion', {
              person: personOf(row.user_id),
              what: whatOf(row),
            })}
            onConfirm={() => void remove(row)}
          />
        </RowActions>
      )}
    />
  );

  return (
    <>
      <p>
        <button
          type="button"
          className="button primary"
          onClick={() => {
            status.say(null);
            setGiving(true);
          }}
        >
          {t('app.equipment.qualifications.give')}
        </button>
      </p>
      <StatusLines status={status} />
      <FilterBar
        data={data}
        items={items}
        filters={filters}
        personName={filters.user ? personOf(filters.user) : ''}
        onPerson={(person) => {
          names.remember(person);
          setFilters({ user: person.id });
        }}
        onChange={setFilters}
      />
      {list(soon, t('app.equipment.qualifications.expiring'), t('app.equipment.qualifications.noneExpiring'))}
      {list(
        others,
        t('app.equipment.qualifications.all'),
        t(
          allAbove
            ? 'app.equipment.qualifications.allAbove'
            : filters.user || filters.target
              ? 'app.equipment.qualifications.noneFound'
              : 'app.equipment.qualifications.none',
        ),
      )}
      {giving && (
        <GiveDialog
          data={data}
          items={items}
          onClose={() => setGiving(false)}
          onGiven={(row, person) => {
            names.remember(person);
            setGiving(false);
            changed(t('app.equipment.qualifications.given', { person: person.display_name, what: whatOf(row) }));
          }}
        />
      )}
      {editing && (
        <ChangeDialog
          row={editing}
          person={personOf(editing.user_id)}
          what={whatOf(editing)}
          onClose={() => setEditing(null)}
          onSaved={(row, left) => {
            setEditing(null);
            changed(after(t('app.admin.saved'), row, left));
          }}
        />
      )}
    </>
  );
}

function StatusLines(props: { status: SectionStatus }) {
  const { translator } = useI18n();
  const { status } = props;
  return (
    <>
      <p className="list-note" role="status" tabIndex={-1} ref={status.line}>
        {status.note}
      </p>
      {status.refusal && (
        <p className="field-error" role="alert" tabIndex={-1} ref={status.alert}>
          {translator.formatProblem(status.refusal)}
        </p>
      )}
    </>
  );
}

function QualificationList(props: {
  title: string;
  state: PagedState<Qualification>;
  empty: string;
  columns: Record<'person' | 'what' | 'until', (row: Qualification) => ReactNode>;
  actions(row: Qualification): ReactNode;
}) {
  const { t } = useI18n();
  const id = useId();
  const { state } = props;
  return (
    <section aria-labelledby={id}>
      <h2 id={id}>{props.title}</h2>
      <Loaded loading={state.loading && !state.items} problem={state.problem} reload={state.reload}>
        {state.items && (
          <AdminList
            rows={state.items}
            rowKey={(row) => row.id}
            caption={props.title}
            empty={props.empty}
            columns={[
              { key: 'person', label: t('app.equipment.qualifications.colPerson'), cell: props.columns.person },
              { key: 'what', label: t('app.equipment.qualifications.colWhat'), cell: props.columns.what },
              { key: 'until', label: t('app.equipment.qualifications.colUntil'), cell: props.columns.until },
            ]}
            actions={props.actions}
          />
        )}
        <ShowMore more={state.more} loading={state.loading} onMore={state.showMore} />
      </Loaded>
    </section>
  );
}

/** A category's name and "Whole category", or an item's name and its category. */
function What(props: {
  row: Qualification;
  items: ReadonlyMap<string, EquipmentItem>;
  categoryName(id: string): string | null;
}) {
  const { t } = useI18n();
  const { row } = props;
  const item = row.target_kind === 'item' ? props.items.get(row.target_id) : undefined;
  const name = row.target_kind === 'category' ? props.categoryName(row.target_id) : (item?.name ?? null);
  const under =
    row.target_kind === 'category'
      ? t('app.equipment.qualifications.wholeCategory')
      : item
        ? props.categoryName(item.categoryId)
        : null;
  return (
    <>
      <div>{name ?? t('app.equipment.qualifications.gone')}</div>
      {name !== null && under && <div className="field-hint">{under}</div>}
    </>
  );
}

/** "until Mar 31, 2027" (the date it is, in no zone) or "no end"; "Ended" once its last day is before Equipment's. */
function Until(props: { row: Qualification; today: string | null }) {
  const { t, tag } = useI18n();
  const until = props.row.valid_until;
  if (until === null) return <>{t('app.equipment.qualifications.noEnd')}</>;
  return (
    <>
      {t('app.equipment.qualifications.until', { day: formatDay(until, tag) })}
      {props.today !== null && until < props.today && (
        <span className="equipment-qualification-ended">{t('app.equipment.qualifications.ended')}</span>
      )}
    </>
  );
}

/** The categories (archived ones too), and the item `value` names when it is one. */
function targetOptions(
  t: (key: string) => string,
  data: EquipmentData,
  items: ReadonlyMap<string, EquipmentItem>,
  value: string,
  empty: string,
): { value: string; label: string; group?: string }[] {
  const categories = data.allCategories.map((category) => ({
    value: category.id,
    label: category.name,
    group: t('app.equipment.qualifications.categories'),
  }));
  const options = [{ value: '', label: empty }, ...categories];
  if (value !== '' && !categories.some((category) => category.value === value)) {
    options.push({
      value,
      label: items.get(value)?.name ?? t('app.equipment.qualifications.gone'),
      group: t('app.equipment.qualifications.items'),
    });
  }
  return options;
}

function FilterBar(props: {
  data: EquipmentData;
  items: ReadonlyMap<string, EquipmentItem>;
  filters: Filters;
  personName: string;
  onPerson(person: PersonOut): void;
  onChange(change: Partial<Filters>): void;
}) {
  const { t } = useI18n();
  const { filters } = props;
  const target = filters.target ?? '';
  return (
    <fieldset className="equipment-qualifications-filters">
      <legend className="visually-hidden">{t('app.equipment.qualifications.filters')}</legend>
      <div>
        <PersonPicker label={t('app.equipment.qualifications.person')} onPick={props.onPerson} />
        {filters.user && (
          <p className="equipment-qualifications-chosen">
            <strong>{props.personName}</strong>{' '}
            <button type="button" className="link-button" onClick={() => props.onChange({ user: null })}>
              {t('app.equipment.qualifications.everyone')}
            </button>
          </p>
        )}
      </div>
      <div>
        <SelectField
          name="target"
          label={t('app.equipment.qualifications.what')}
          options={targetOptions(t, props.data, props.items, target, t('app.equipment.qualifications.everything'))}
          value={target}
          onChange={(event) => props.onChange({ target: event.target.value || null })}
        />
        <ItemSearch data={props.data} items={props.items} onPick={(item) => props.onChange({ target: item.id })} />
      </div>
      <label className="equipment-find-switch">
        <input
          type="checkbox"
          checked={filters.ended}
          onChange={(event) => props.onChange({ ended: event.target.checked })}
        />
        {t('app.equipment.qualifications.showEnded')}
      </label>
    </fieldset>
  );
}

/** A search of the items by name, in the tree's order, a few at a time: each answer a button that picks it. */
function ItemSearch(props: {
  data: EquipmentData;
  items: ReadonlyMap<string, EquipmentItem>;
  onPick(item: EquipmentItem): void;
}) {
  const { t, tag } = useI18n();
  const id = useId();
  const [text, setText] = useState('');
  const query = text.trim().toLocaleLowerCase(tag);
  const found = query
    ? [...props.items.values()].filter((item) => item.name.toLocaleLowerCase(tag).includes(query))
    : [];
  const shown = found.slice(0, FOUND);
  const pick = (item: EquipmentItem) => {
    props.onPick(item);
    setText('');
  };
  const key = (event: KeyboardEvent<HTMLInputElement>) => {
    // The search is no value of the form it's in: Enter picks the only answer, and never sends the form.
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const [only] = shown;
    if (only && shown.length === 1) pick(only);
  };
  const hint = !query
    ? ''
    : found.length === 0
      ? t('app.equipment.qualifications.noItem')
      : found.length > FOUND
        ? t('app.equipment.qualifications.moreItems')
        : '';
  return (
    <div className="field">
      <label htmlFor={id}>{t('app.equipment.qualifications.findItem')}</label>
      <input
        id={id}
        type="search"
        autoComplete="off"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={key}
      />
      {shown.length > 0 && (
        <ul className="equipment-items-found">
          {shown.map((item) => {
            const category = props.data.allCategories.find((found) => found.id === item.categoryId)?.name;
            const where = [category, item.path.join(' / ')].filter(Boolean).join(' · ');
            return (
              <li key={item.id}>
                <button type="button" className="button equipment-found-button" onClick={() => pick(item)}>
                  {item.name} <span className="field-hint">{where}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <p role="status" className="field-hint">
        {hint}
      </p>
    </div>
  );
}

/** The refusal of an account or a target that is gone, at its field in the page's words. */
function goneProblem(error: unknown): ApiProblem | null {
  if (!(error instanceof ApiProblem)) return null;
  const gone = (error.problem.errors ?? []).filter((item) => item.code === 'reference.not_found');
  if (gone.length === 0) return null;
  return formProblem(
    gone.map((item) =>
      item.path.includes('user_id')
        ? { path: ['user_id'], code: 'app.equipment.qualifications.personGone' }
        : { path: ['target_id'], code: 'app.equipment.qualifications.whatGone' },
    ),
  );
}

function GiveDialog(props: {
  data: EquipmentData;
  items: ReadonlyMap<string, EquipmentItem>;
  onClose(): void;
  onGiven(row: Qualification, person: PersonOut): void;
}) {
  const { t } = useI18n();
  const { products } = useClients();
  const [person, setPerson] = useState<PersonOut | null>(null);
  const [target, setTarget] = useState('');
  // The one it said exists, for the link that shows it.
  const [exists, setExists] = useState<Filters | null>(null);
  const sent = useRef<Filters | null>(null);

  const submit = async (form: FormData) => {
    setExists(null);
    const day = String(form.get('valid_until') ?? '').trim();
    const missing = [
      ...(person ? [] : [{ path: ['user_id'], code: 'app.equipment.qualifications.personNeeded' }]),
      ...(target ? [] : [{ path: ['target_id'], code: 'app.equipment.qualifications.whatNeeded' }]),
      ...(day === '' || DAY.test(day)
        ? []
        : [{ path: ['valid_until'], code: 'app.equipment.qualifications.dayInvalid' }]),
    ];
    if (missing.length > 0 || !person) throw formProblem(missing);
    const kind = props.data.allCategories.some((category) => category.id === target) ? 'category' : 'item';
    sent.current = { user: person.id, target, ended: true };
    let made: Qualification;
    try {
      made = await unwrap(
        products.POST(LIST, {
          body: { user_id: person.id, target_kind: kind, target_id: target, ...(day ? { valid_until: day } : {}) },
        }),
      );
    } catch (error) {
      throw goneProblem(error) ?? error;
    }
    props.onGiven(made, person);
  };

  const cancel = (
    <button type="button" className="button" onClick={props.onClose}>
      {t('app.cancel')}
    </button>
  );
  return (
    <Dialog title={t('app.equipment.qualifications.give')} onClose={props.onClose}>
      <Form
        submit={t('app.equipment.qualifications.giveSubmit')}
        actions={cancel}
        onSubmit={submit}
        onProblem={(problem) => setExists(problem.code === EXISTS ? sent.current : null)}
      >
        {exists && (
          <p>
            <Link to={{ search: `?${filterQuery(exists)}` }} onClick={props.onClose}>
              {t('app.equipment.qualifications.showIt')}
            </Link>
          </p>
        )}
        <FieldGroup name="user_id" legend={t('app.equipment.qualifications.person')}>
          {person && (
            <p className="equipment-qualifications-chosen">
              <strong>{person.display_name}</strong>{' '}
              <button type="button" className="link-button" onClick={() => setPerson(null)}>
                {t('app.equipment.qualifications.otherPerson')}
              </button>
            </p>
          )}
          {!person && <PersonPicker label={t('app.equipment.qualifications.findPerson')} onPick={setPerson} />}
        </FieldGroup>
        <SelectField
          name="target_id"
          label={t('app.equipment.qualifications.qualifiedFor')}
          options={targetOptions(t, props.data, props.items, target, t('app.equipment.qualifications.choose'))}
          value={target}
          onChange={(event) => setTarget(event.target.value)}
        />
        <ItemSearch data={props.data} items={props.items} onPick={(item) => setTarget(item.id)} />
        <Field
          name="valid_until"
          type="date"
          label={t('app.equipment.qualifications.lastDay')}
          hint={t('app.equipment.qualifications.lastDayHint')}
        />
      </Form>
    </Dialog>
  );
}

function ChangeDialog(props: {
  row: Qualification;
  person: string;
  what: string;
  onClose(): void;
  onSaved(row: Qualification, left: number): void;
}) {
  const { t } = useI18n();
  const { products } = useClients();
  const { row } = props;

  const submit = async (form: FormData) => {
    const day = String(form.get('valid_until') ?? '').trim();
    if (day !== '' && !DAY.test(day)) {
      throw formProblem([{ path: ['valid_until'], code: 'app.equipment.qualifications.dayInvalid' }]);
    }
    const changed = await unwrap(
      products.PATCH(ONE, { params: { path: { qualification_id: row.id } }, body: { valid_until: day || null } }),
    );
    props.onSaved(row, changed.future_bookings);
  };

  const cancel = (
    <button type="button" className="button" onClick={props.onClose}>
      {t('app.cancel')}
    </button>
  );
  return (
    <Dialog title={t('app.equipment.qualifications.change')} onClose={props.onClose}>
      <p>{t('app.equipment.qualifications.of', { person: props.person, what: props.what })}</p>
      <Form submit={t('app.save')} actions={cancel} onSubmit={submit}>
        <Field
          name="valid_until"
          type="date"
          label={t('app.equipment.qualifications.lastDay')}
          hint={t('app.equipment.qualifications.lastDayHint')}
          defaultValue={row.valid_until ?? ''}
        />
      </Form>
    </Dialog>
  );
}
