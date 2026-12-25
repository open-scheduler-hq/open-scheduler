/**
 * A workspace's blocked periods (`…/workspaces/<id>/blocked-periods`): current and coming
 * periods by start, the past ones folded under "Past periods", newest first; each with its time in the workspace's
 * zone, its booking types and tree entries by name, and whether it refuses or warns, deleted from its row after a
 * question. A new one (`…/new`) and one's own page share a form: name; whole days (the workspace's day starts) or
 * start and end (its wall times); every booking type or chosen ones; the whole tree or chosen entries (an entry
 * covers everything under it); what happens to a booking in it; a description. Times go through `zoned`, never the
 * browser's zone; a time is sent only when its input's text changed, and a list only when the choice changed, gone ids
 * dropped then.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import type { ApiClient, Problem } from '@open-scheduler/core';
import { type ReactNode, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApiProblem, problemOf, unwrap } from '../api/problems';
import type { BlockedPeriodIn, BlockedPeriodOut, BlockedPeriodPatch, BookingTypeOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { Actions } from '../ui/actions';
import { ConfirmButton } from '../ui/confirm-button';
import { DayField, DayTimeField } from '../ui/day-field';
import { CheckboxField, Field, FieldGroup, SelectField, TextAreaField } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { formatWhen } from '../ui/when';
import { readBookingTypes } from './booking-types';
import { ChoiceLine, ChoiceList } from './choices';
import { Folded } from './folded';
import { GoneNote } from './gone-ids';
import { AdminList, focusAfterRow, Lead, RowRefusal, rowIn, useFocusLater } from './list';
import { everyPage, PAGE } from './names';
import { formProblem } from './refusal';
import { readResourceNames } from './resource-names';
import { StatusLine } from './status-line';
import { type TreeRow, treeRows } from './tree';
import { useWorkspaceAdmin, WorkspaceSection } from './workspace-layout';
import { allDayOf, dayIn, dayStart, fromLocalInput, nextDay, toLocalInput } from './zoned';

const VIOLATIONS = ['reject', 'warn'] as const;
type Item = { path: string[]; code: string };

/** What the form chooses from: the workspace's booking types and its tree's entries. */
export interface Choices {
  types: readonly BookingTypeOut[];
  tree: readonly TreeRow[];
}

/** Every page of the workspace's blocked periods. */
export async function readPeriods(library: ApiClient, signal: AbortSignal, workspaceId: string) {
  return everyPage((cursor) =>
    unwrap(
      library.GET('/v1/blocked-periods', {
        params: { query: { workspace_id: workspaceId, limit: PAGE, ...(cursor ? { cursor } : {}) } },
        signal,
      }),
    ),
  );
}

/** The workspace's booking types and its tree's entries, named. */
export async function readChoices(library: ApiClient, signal: AbortSignal, workspaceId: string): Promise<Choices> {
  const [types, nodes] = await Promise.all([
    readBookingTypes(library, signal, workspaceId),
    unwrap(
      library.GET('/v1/workspaces/{workspace_id}/nodes', { params: { path: { workspace_id: workspaceId } }, signal }),
    ),
  ]);
  const resources = nodes.flatMap((node) => (node.resource_id === null ? [] : [node.resource_id]));
  const names = await readResourceNames(library, signal, resources);
  return { types: types.items, tree: treeRows(nodes, names) };
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

/**
 * The `BlockedPeriodIn` of a new period (`stored` null), or the `BlockedPeriodPatch` of what changed against `stored`.
 * Whole days are the workspace's day starts, the end the start of the day after the last; times are its wall times.
 * A time is sent only when its input's text differs from what the stored one shows; a list only when the choice
 * differs from the stored ids that still exist (`known`), so a gone id is dropped then and kept through anything else.
 */
export function blockedPeriodBody(
  data: FormData,
  stored: BlockedPeriodOut | null,
  workspaceId: string,
  zone: string,
  known: { types: ReadonlySet<string>; nodes: ReadonlySet<string> },
): BlockedPeriodIn | BlockedPeriodPatch {
  const text = (name: string) => String(data.get(name) ?? '').trim();
  const problems: Item[] = [];
  const allDay = data.get('all_day') !== null;
  const storedDays = stored ? allDayOf(stored.start, stored.end, zone) : null;

  const time = (name: 'start' | 'end'): { value: string; changed: boolean } => {
    if (allDay) {
      const field = name === 'start' ? 'first_day' : 'last_day';
      const day = text(field);
      if (day === '') {
        problems.push({ path: [field], code: 'app.grants.dateRequired' });
        return { value: '', changed: false };
      }
      const value = name === 'start' ? dayStart(day, zone) : dayStart(nextDay(day), zone);
      const was = storedDays ? (name === 'start' ? storedDays.first : storedDays.last) : null;
      return { value, changed: day !== was };
    }
    const local = text(name);
    try {
      const value = fromLocalInput(local, zone);
      return { value, changed: !stored || local !== toLocalInput(stored[name], zone) };
    } catch {
      problems.push({ path: [name], code: 'app.blocked.timeInvalid' });
      return { value: '', changed: false };
    }
  };

  const list = (field: 'booking_type_ids' | 'node_ids', ids: ReadonlySet<string>) => {
    const chosen = text(field === 'booking_type_ids' ? 'types_mode' : 'nodes_mode') === 'chosen';
    const checked = data.getAll(field).map(String);
    const value = chosen ? checked : [];
    const was = stored?.[field] ?? null;
    const changed =
      !was ||
      chosen !== was.length > 0 ||
      (chosen &&
        !sameSet(
          checked,
          was.filter((id) => ids.has(id)),
        ));
    if (changed && chosen && checked.length === 0) problems.push({ path: [field], code: 'app.blocked.chooseOne' });
    return { value, changed };
  };

  const start = time('start');
  const end = time('end');
  const types = list('booking_type_ids', known.types);
  const nodes = list('node_ids', known.nodes);
  if (problems.length > 0) throw formProblem(problems);
  const onViolation = text('on_violation') === 'warn' ? 'warn' : 'reject';
  const description = text('description') || null;
  if (!stored) {
    return {
      workspace_id: workspaceId,
      name: text('name'),
      start: start.value,
      end: end.value,
      booking_type_ids: types.value,
      node_ids: nodes.value,
      on_violation: onViolation,
      description,
    };
  }
  const changes: BlockedPeriodPatch = {};
  if (text('name') !== stored.name) changes.name = text('name');
  if (start.changed) changes.start = start.value;
  if (end.changed) changes.end = end.value;
  if (types.changed) changes.booking_type_ids = types.value;
  if (nodes.changed) changes.node_ids = nodes.value;
  if (onViolation !== stored.on_violation) changes.on_violation = onViolation;
  if (description !== stored.description) changes.description = description;
  return changes;
}

/** The server's refusal of `start` or `end` shown at the first or last day when the form is in whole days. */
export function atDays(error: unknown, data: FormData): unknown {
  if (!(error instanceof ApiProblem) || data.get('all_day') === null || !error.problem.errors) return error;
  const fields: Record<string, string> = { start: 'first_day', end: 'last_day' };
  return new ApiProblem(
    {
      ...error.problem,
      errors: error.problem.errors.map((item) => {
        const field = fields[String(item.path?.[0])];
        return field ? { ...item, path: [field, ...(item.path ?? []).slice(1)] } : item;
      }),
    },
    error.handled,
  );
}

function Mode(props: {
  name: string;
  value: 'all' | 'chosen';
  labels: { all: string; chosen: string };
  disabled: boolean;
  onChange(value: 'all' | 'chosen'): void;
}) {
  return (
    <ChoiceList>
      {(['all', 'chosen'] as const).map((value) => (
        <ChoiceLine
          key={value}
          kind="radio"
          name={props.name}
          value={value}
          label={props.labels[value]}
          checked={props.value === value}
          disabled={props.disabled}
          onChange={() => props.onChange(value)}
        />
      ))}
    </ChoiceList>
  );
}

/** Said beside the fields in the page's quiet voice. */
function Hint(props: { children: ReactNode }) {
  return (
    <Typography variant="body2" sx={{ color: 'text.secondary' }}>
      {props.children}
    </Typography>
  );
}

export function PeriodFields(props: {
  period: BlockedPeriodOut | null;
  choices: Choices;
  zone: string;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const { period, choices, zone, disabled } = props;
  const stored = period ? allDayOf(period.start, period.end, zone) : null;
  const [allDay, setAllDay] = useState(period ? stored !== null : true);
  const [typesMode, setTypesMode] = useState<'all' | 'chosen'>(period?.booking_type_ids.length ? 'chosen' : 'all');
  const [nodesMode, setNodesMode] = useState<'all' | 'chosen'>(period?.node_ids.length ? 'chosen' : 'all');
  const types = new Set(choices.types.map((type) => type.id));
  const nodes = new Set(choices.tree.map((row) => row.node.id));
  const goneTypes = (period?.booking_type_ids ?? []).filter((id) => !types.has(id)).length;
  const goneNodes = (period?.node_ids ?? []).filter((id) => !nodes.has(id)).length;
  // A timed period's days: its start's, and the day of its last instant (an end at midnight ends the day before).
  const lastInstant = period ? new Date(Date.parse(period.end) - 1).toISOString() : '';
  const days = period ? (stored ?? { first: dayIn(period.start, zone), last: dayIn(lastInstant, zone) }) : null;

  return (
    <>
      <Field name="name" label={t('app.blocked.name')} required defaultValue={period?.name ?? ''} disabled={disabled} />
      <CheckboxField
        name="all_day"
        label={t('app.blocked.allDay')}
        defaultChecked={allDay}
        disabled={disabled}
        onChange={setAllDay}
      />
      {/* Keyed: without keys React keeps the same inputs and only changes their type, and a browser then drops the
          value a date can't hold, so ticking "All day" would blank the days. */}
      {allDay ? (
        <>
          <DayField
            key="first_day"
            name="first_day"
            label={t('app.blocked.firstDay')}
            required
            defaultValue={days?.first ?? ''}
            disabled={disabled}
          />
          <DayField
            key="last_day"
            name="last_day"
            label={t('app.blocked.lastDay')}
            required
            defaultValue={days?.last ?? ''}
            disabled={disabled}
          />
        </>
      ) : (
        <>
          <DayTimeField
            key="start"
            name="start"
            label={t('app.blocked.start')}
            required
            defaultValue={period ? toLocalInput(period.start, zone) : ''}
            disabled={disabled}
          />
          <DayTimeField
            key="end"
            name="end"
            label={t('app.blocked.end')}
            required
            defaultValue={period ? toLocalInput(period.end, zone) : ''}
            disabled={disabled}
          />
        </>
      )}
      <Hint>{t('app.blocked.inZone', { zone })}</Hint>
      <FieldGroup name="booking_type_ids" legend={t('app.blocked.types')}>
        <Mode
          name="types_mode"
          value={typesMode}
          labels={{ all: t('app.blocked.everyType'), chosen: t('app.blocked.chosenTypes') }}
          disabled={disabled}
          onChange={setTypesMode}
        />
        {typesMode === 'chosen' && (
          <ChoiceList nested>
            {choices.types.map((type) => (
              <ChoiceLine
                key={type.id}
                kind="checkbox"
                name="booking_type_ids"
                value={type.id}
                label={type.name}
                defaultChecked={period?.booking_type_ids.includes(type.id) ?? false}
                disabled={disabled}
              />
            ))}
          </ChoiceList>
        )}
        <GoneNote count={goneTypes} />
      </FieldGroup>
      <FieldGroup name="node_ids" legend={t('app.blocked.where')}>
        <Mode
          name="nodes_mode"
          value={nodesMode}
          labels={{ all: t('app.blocked.wholeTree'), chosen: t('app.blocked.chosenEntries') }}
          disabled={disabled}
          onChange={setNodesMode}
        />
        {nodesMode === 'chosen' && (
          <ChoiceList nested>
            <Hint>{t('app.blocked.entryHint')}</Hint>
            {choices.tree.map((row) => (
              <ChoiceLine
                key={row.node.id}
                kind="checkbox"
                name="node_ids"
                value={row.node.id}
                label={row.name || t('app.quotas.goneResource')}
                depth={row.depth}
                defaultChecked={period?.node_ids.includes(row.node.id) ?? false}
                disabled={disabled}
              />
            ))}
          </ChoiceList>
        )}
        <GoneNote count={goneNodes} />
      </FieldGroup>
      <SelectField
        name="on_violation"
        label={t('app.blocked.onViolation')}
        options={VIOLATIONS.map((value) => ({ value, label: t(`app.blocked.onViolation.${value}`) }))}
        defaultValue={period?.on_violation ?? 'reject'}
        disabled={disabled}
      />
      <TextAreaField
        name="description"
        label={t('app.blocked.description')}
        rows={3}
        defaultValue={period?.description ?? ''}
        disabled={disabled}
      />
    </>
  );
}

export function knownOf(choices: Choices | undefined) {
  return {
    types: new Set((choices?.types ?? []).map((type) => type.id)),
    nodes: new Set((choices?.tree ?? []).map((row) => row.node.id)),
  };
}

export function BlockedPeriodsPage() {
  const { t, tag, translator } = useI18n();
  const { library } = useClients();
  const { workspace, admin, base } = useWorkspaceAdmin();
  const read = useApi(
    async (signal) => {
      const [periods, choices] = await Promise.all([
        readPeriods(library, signal, workspace.id),
        readChoices(library, signal, workspace.id),
      ]);
      return { periods, choices };
    },
    [library, workspace.id],
  );
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [refusal, setRefusal] = useState<{ id: string; problem: Problem } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const listArea = useRef<HTMLDivElement>(null);
  const later = useFocusLater();

  const remove = async (item: BlockedPeriodOut) => {
    setRefusal(null);
    setNote(null);
    const moveOn = focusAfterRow(rowIn(listArea.current, item.id), statusLine.current);
    try {
      await unwrap(
        library.DELETE('/v1/blocked-periods/{blocked_period_id}', {
          params: { path: { blocked_period_id: item.id } },
        }),
      );
    } catch (error) {
      const found = problemOf(error);
      if (found.handled) return;
      if (found.problem.status !== 404) {
        setRefusal({ id: item.id, problem: found.problem });
        return;
      }
    }
    setRemoved((before) => new Set([...before, item.id]));
    setNote(t('app.blocked.deleted'));
    later(moveOn);
  };

  const typeNames = new Map((read.data?.choices.types ?? []).map((type) => [type.id, type.name]));
  const nodeNames = new Map((read.data?.choices.tree ?? []).map((row) => [row.node.id, row.name]));
  const named = (ids: readonly string[], names: ReadonlyMap<string, string>, none: string) =>
    ids.length === 0
      ? none
      : ids
          .flatMap((id) => {
            const name = names.get(id);
            return name ? [name] : [];
          })
          .join(', ');
  const now = Date.now();
  const all = (read.data?.periods.items ?? []).filter((item) => !removed.has(item.id));
  const coming = all.filter((item) => Date.parse(item.end) > now).sort((a, b) => a.start.localeCompare(b.start));
  const past = all.filter((item) => Date.parse(item.end) <= now).sort((a, b) => b.start.localeCompare(a.start));
  const list = (rows: BlockedPeriodOut[], caption: string, empty: string) => (
    <AdminList<BlockedPeriodOut>
      caption={caption}
      empty={empty}
      rows={rows}
      rowKey={(item) => item.id}
      columns={[
        {
          key: 'name',
          label: t('app.blocked.name'),
          cell: (item) => <Link to={`${base}/blocked-periods/${item.id}`}>{item.name}</Link>,
        },
        {
          key: 'when',
          label: t('app.blocked.when'),
          cell: (item) => formatWhen(item.start, item.end, tag, workspace.time_zone),
        },
        {
          key: 'types',
          label: t('app.blocked.types'),
          cell: (item) => named(item.booking_type_ids, typeNames, t('app.blocked.everyType')),
        },
        {
          key: 'where',
          label: t('app.blocked.where'),
          cell: (item) => named(item.node_ids, nodeNames, t('app.blocked.wholeTree')),
        },
        {
          key: 'violation',
          label: t('app.blocked.onViolation'),
          cell: (item) => t(`app.blocked.does.${item.on_violation}`),
        },
      ]}
      actions={(item) => (
        <>
          <ConfirmButton
            label={t('app.delete')}
            confirm={t('app.blocked.deleteConfirm')}
            disabled={!admin}
            onConfirm={() => void remove(item)}
          />
          {refusal?.id === item.id && <RowRefusal>{translator.formatProblem(refusal.problem)}</RowRefusal>}
        </>
      )}
    />
  );

  return (
    <WorkspaceSection label="app.workspaceAdmin.blockedPeriods">
      <StatusLine ref={statusLine}>{note}</StatusLine>
      <Lead>
        {admin ? (
          <Actions>
            <Button variant="contained" color="primary" component={Link} to={`${base}/blocked-periods/new`}>
              {t('app.blocked.new')}
            </Button>
          </Actions>
        ) : (
          <Notice kind="info">{t('app.adminWorkspaces.onlyAdmins')}</Notice>
        )}
        <Hint>{t('app.blocked.inZone', { zone: workspace.time_zone })}</Hint>
        {read.data?.periods.cut && <Notice kind="warning">{t('app.admin.catalogCut')}</Notice>}
      </Lead>
      <Loaded loading={read.loading && !read.data} problem={read.problem} reload={read.reload}>
        <div ref={listArea}>
          {list(coming, t('app.workspaceAdmin.blockedPeriods'), t('app.blocked.none'))}
          {past.length > 0 && (
            <Box sx={{ mt: 2 }}>
              <Folded summary={t('app.blocked.past')}>{list(past, t('app.blocked.past'), '')}</Folded>
            </Box>
          )}
        </div>
      </Loaded>
    </WorkspaceSection>
  );
}

export function NewBlockedPeriodPage() {
  const { t } = useI18n();
  const { library } = useClients();
  const { workspace, admin, base } = useWorkspaceAdmin();
  const navigate = useNavigate();
  const choices = useApi((signal) => readChoices(library, signal, workspace.id), [library, workspace.id]);

  const create = async (data: FormData) => {
    const body = blockedPeriodBody(data, null, workspace.id, workspace.time_zone, knownOf(choices.data));
    let created: BlockedPeriodOut;
    try {
      created = await unwrap(library.POST('/v1/blocked-periods', { body: body as BlockedPeriodIn }));
    } catch (error) {
      throw atDays(error, data);
    }
    navigate(`${base}/blocked-periods/${created.id}`);
  };

  return (
    <WorkspaceSection label="app.blocked.new">
      <p>
        <Link to={`${base}/blocked-periods`}>{t('app.blocked.all')}</Link>
      </p>
      {!admin && (
        <Lead>
          <Notice kind="info">{t('app.adminWorkspaces.onlyAdmins')}</Notice>
        </Lead>
      )}
      <Loaded loading={choices.loading && !choices.data} problem={choices.problem} reload={choices.reload}>
        {choices.data && (
          <Form onSubmit={create} submit={t('app.blocked.create')} disabled={!admin}>
            <PeriodFields period={null} choices={choices.data} zone={workspace.time_zone} disabled={!admin} />
          </Form>
        )}
      </Loaded>
    </WorkspaceSection>
  );
}

export function BlockedPeriodPage() {
  const { t } = useI18n();
  const { library } = useClients();
  const { workspace, admin, base } = useWorkspaceAdmin();
  const { period: id = '' } = useParams();
  const read = useApi(
    (signal) =>
      unwrap(
        library.GET('/v1/blocked-periods/{blocked_period_id}', { params: { path: { blocked_period_id: id } }, signal }),
      ),
    [library, id],
  );
  const choices = useApi((signal) => readChoices(library, signal, workspace.id), [library, workspace.id]);
  const [saved, setSaved] = useState<BlockedPeriodOut | null>(null);
  const [gone, setGone] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const later = useFocusLater();
  const period = saved?.id === id ? saved : read.data;
  const all = (
    <p>
      <Link to={`${base}/blocked-periods`}>{t('app.blocked.all')}</Link>
    </p>
  );

  if (gone || read.problem?.status === 404 || (period && period.workspace_id !== workspace.id)) {
    return (
      <WorkspaceSection label="app.workspaceAdmin.blockedPeriods">
        <p>{t('app.blocked.gone')}</p>
        {all}
      </WorkspaceSection>
    );
  }

  const save = async (data: FormData) => {
    if (!period) return;
    setNote(null);
    const changes = blockedPeriodBody(
      data,
      period,
      workspace.id,
      workspace.time_zone,
      knownOf(choices.data),
    ) as BlockedPeriodPatch;
    if (Object.keys(changes).length === 0) {
      setNote(t('app.admin.unchanged'));
      return;
    }
    try {
      setSaved(
        await unwrap(
          library.PATCH('/v1/blocked-periods/{blocked_period_id}', {
            params: { path: { blocked_period_id: period.id } },
            body: changes,
          }),
        ),
      );
    } catch (error) {
      if (problemOf(error).problem.status === 404) {
        setGone(true);
        return;
      }
      throw atDays(error, data);
    }
    setNote(t('app.admin.saved'));
    later(() => statusLine.current?.focus());
  };

  const section = period?.name ?? t('app.workspaceAdmin.blockedPeriods');
  return (
    <Page title={section} documentTitle={t('app.workspaceAdmin.tab', { section, workspace: workspace.name })}>
      {all}
      <StatusLine ref={statusLine}>{note}</StatusLine>
      {!admin && (
        <Lead>
          <Notice kind="info">{t('app.adminWorkspaces.onlyAdmins')}</Notice>
        </Lead>
      )}
      <Loaded
        loading={(read.loading && !period) || (choices.loading && !choices.data)}
        problem={read.problem ?? choices.problem}
        reload={() => {
          read.reload();
          choices.reload();
        }}
      >
        {period && choices.data && (
          <Form
            key={period.updated_at + JSON.stringify(period)}
            onSubmit={save}
            submit={t('app.save')}
            disabled={!admin}
          >
            <PeriodFields period={period} choices={choices.data} zone={workspace.time_zone} disabled={!admin} />
          </Form>
        )}
      </Loaded>
    </Page>
  );
}
