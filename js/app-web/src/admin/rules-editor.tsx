/**
 * A booking type's rules: rows of five kinds, added from "Add a rule" (up to the library's
 * 20) and removed with a button, each refused or allowed with a warning when broken. Length and notice bounds are a
 * whole number and a unit; a stored bound in no single unit is kept "As saved". Working time applies to the whole
 * booking or its start and end. "No overlap" names the types it can't overlap: "This type" alone is the library's
 * `[]`, with others it's the type's own id among them. A plugin rule is named from the active plugins' rule kinds,
 * with its settings as JSON; one whose plugin is off is kept as it is. A row nobody touched is sent as it was read,
 * except an overlap row's gone types (the Global Constraints). Controls are named by the body's paths
 * (`rules.2.max`), so the server's texts land where they belong.
 *
 * Rules across resources (M8 spec §2.4, §2.5): "At most at once" (`concurrent`) has a number, what it's counted
 * among (the tree's group, the workspace, or the resources sharing a `select` or `text` field's value) and the types
 * it counts, chosen as "No overlap"'s are; "Listed people only" (`allowed_users`) names a `principals` field of the
 * resource types and what an empty field means. A stored field the resource types no longer have is kept "As saved".
 */
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { Schemas } from '@open-scheduler/core';
import { type ReactNode, useRef, useState } from 'react';
import { ApiProblem, unwrap } from '../api/problems';
import type { PluginOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { keyOrText, pluginText } from '../plugins/load';
import { useClients } from '../session/session';
import { Field, FieldGroup, SelectField, TextAreaField } from '../ui/field';
import { Hint } from '../ui/hint';
import { Notice } from '../ui/notice';
import { Pair } from '../ui/pair';
import { readCatalog } from './catalog';
import { ChoiceLine, ChoiceList } from './choices';
import { DURATION_UNITS, type DurationUnit, joinDuration, splitDuration } from './duration';
import { Extra } from './editor-row';
import { GoneNote, keptIds } from './gone-ids';
import { formProblem } from './refusal';
import { FRAMED } from './rows';

export type RuleIn =
  | Schemas['DurationRuleIn']
  | Schemas['NoticeRuleIn']
  | Schemas['WorkingTimeRuleIn']
  | Schemas['OverlapRuleIn']
  | Schemas['ConcurrentRuleIn']
  | Schemas['AllowedUsersRuleIn']
  | Schemas['PluginRuleIn'];
type Kind = RuleIn['kind'];

/** A field of the organization's resource types, which the rules across resources name. */
export interface ResourceFieldChoice {
  key: string;
  label: string;
  type: string;
}

/** The library's limit on a type's rules. */
export const MAX_RULES = 20;
const KINDS: readonly Kind[] = [
  'duration',
  'notice',
  'working_time',
  'overlap',
  'concurrent',
  'allowed_users',
  'plugin',
];
const SCOPE_TYPES = new Set(['select', 'text']);
const WORKING_TIME_SCOPES = ['entire', 'endpoints', 'some'] as const;
const SELF = 'self';

/** A plugin's kind of rule; `settings`: whether it takes any. */
export interface RuleKindChoice {
  name: string;
  plugin: string;
  settings: boolean;
}

/** The active plugins' rule kinds, each under its plugin's name. */
export function useRuleKinds(): readonly RuleKindChoice[] {
  const { library } = useClients();
  const plugins = useApi<PluginOut[]>((signal) => unwrap(library.GET('/v1/plugins', { signal })), [library]);
  return (plugins.data ?? []).flatMap((plugin) =>
    plugin.rule_kinds.map((name) => ({
      name,
      plugin: plugin.name,
      // An older server doesn't say it: then they're asked for, as before.
      settings: !(plugin.rule_kinds_without_settings ?? []).includes(name),
    })),
  );
}

/** The fields of the organization's resource types (every page), for the rules across resources; none until read. */
export function useResourceFields(): readonly ResourceFieldChoice[] {
  const { library } = useClients();
  const read = useApi((signal) => readCatalog(library, signal, { resourceTypes: true }), [library]);
  return (read.data?.resourceTypes ?? []).flatMap((type) =>
    type.field_defs.map((field) => ({ key: field.key, label: field.label, type: field.type })),
  );
}

interface Row {
  /** React's key. */
  id: number;
  /** Its index among the stored rules, or null for a new one. */
  origin: number | null;
  kind: Kind;
  edited: boolean;
}

/** A row's fields, under each other; a change to one of them marks the row as edited. */
const RuleFields = styled('div')({ display: 'grid', gap: 14, marginBottom: 14 });

/** The kind to add and its button, in line with the field's box; the button wraps under it on a phone. */
const AddLine = styled('div')({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'flex-end',
  gap: 8,
  marginTop: 12,
  '& > .field': { flex: '1 1 12rem' },
});

/** A length's or a notice's bound: a whole number and a unit, or the stored value "As saved". */
function Bound(props: {
  at: string;
  legend: string;
  value: string | null;
  unit: DurationUnit;
  disabled: boolean;
  onChange(): void;
}) {
  const { t } = useI18n();
  const split = props.value ? splitDuration(props.value) : null;
  const saved = props.value && !split ? props.value : null;
  const [unit, setUnit] = useState<string>(saved ? 'saved' : (split?.unit ?? props.unit));
  return (
    <FieldGroup name={props.at} legend={props.legend}>
      <Pair>
        <Extra hidden={unit === 'saved'}>
          <Field
            name={`${props.at}.amount`}
            label={t('app.rules.number')}
            type="number"
            min="0"
            step="1"
            inputMode="numeric"
            defaultValue={split?.amount ?? ''}
            disabled={props.disabled || unit === 'saved'}
          />
        </Extra>
        <SelectField
          name={`${props.at}.unit`}
          label={t('app.rules.unit')}
          options={[
            ...(saved ? [{ value: 'saved', label: t('app.rules.asSaved', { value: saved }) }] : []),
            ...DURATION_UNITS.map((item) => ({ value: item, label: t(`app.rules.unit.${item}`) })),
          ]}
          value={unit}
          disabled={props.disabled}
          onChange={(value) => {
            setUnit(value);
            props.onChange();
          }}
        />
      </Pair>
    </FieldGroup>
  );
}

function OnViolation(props: { at: string; value: string | undefined; disabled: boolean; onChange(): void }) {
  const { t } = useI18n();
  return (
    <SelectField
      name={`${props.at}.on_violation`}
      label={t('app.rules.onViolation')}
      options={(['reject', 'warn'] as const).map((value) => ({
        value,
        label: t(`app.bookingTypes.conflict.${value}`),
      }))}
      defaultValue={props.value ?? 'reject'}
      disabled={props.disabled}
      onChange={props.onChange}
    />
  );
}

/** A row's booking types: "This type" and, once the type is saved, the workspace's others. */
function TypeChoices(props: {
  at: string;
  legend: string;
  ids: readonly string[];
  stored: boolean;
  self: string | null;
  others: readonly { id: string; name: string }[];
  known: ReadonlySet<string>;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const { ids } = props;
  const self = !props.stored || ids.length === 0 || (props.self !== null && ids.includes(props.self));
  const gone = ids.filter((id) => !props.known.has(id)).length;
  return (
    <FieldGroup name={props.at} legend={props.legend}>
      <ChoiceList>
        <ChoiceLine
          kind="checkbox"
          name={props.at}
          value={SELF}
          label={t('app.rules.thisType')}
          defaultChecked={self}
          disabled={props.disabled}
        />
        {props.self !== null &&
          props.others.map((type) => (
            <ChoiceLine
              key={type.id}
              kind="checkbox"
              name={props.at}
              value={type.id}
              label={type.name}
              defaultChecked={ids.includes(type.id)}
              disabled={props.disabled}
            />
          ))}
      </ChoiceList>
      {props.self === null && <Hint>{t('app.rules.overlapNew')}</Hint>}
      <GoneNote count={gone} />
    </FieldGroup>
  );
}

/** A plugin's rule: which of the kinds, and its settings where that kind takes any. */
function PluginRule(props: {
  at: string;
  rule: Extract<RuleIn, { kind: 'plugin' }> | undefined;
  kinds: readonly RuleKindChoice[];
  disabled: boolean;
  onChange(): void;
}) {
  const { t } = useI18n();
  const { at, rule, kinds, disabled } = props;
  const [name, setName] = useState(rule?.name ?? kinds[0]?.name ?? '');
  const plain = kinds.some((kind) => kind.name === name && !kind.settings);
  return (
    <>
      <SelectField
        name={`${at}.name`}
        label={t('app.rules.pluginRule')}
        options={kinds.map((kind) => ({
          value: kind.name,
          label: keyOrText(t, `${kind.name}.name`, kind.name),
          group: pluginText(t, kind.plugin).name,
        }))}
        value={name}
        disabled={disabled}
        onChange={(value) => {
          setName(value);
          props.onChange();
        }}
      />
      <input type="hidden" name={`${at}.plain`} value={plain ? '1' : ''} />
      <Extra hidden={plain}>
        <TextAreaField
          name={`${at}.params`}
          label={t('app.rules.params')}
          rows={3}
          spellCheck={false}
          defaultValue={JSON.stringify(rule?.params ?? {}, null, 2)}
          disabled={disabled}
        />
      </Extra>
    </>
  );
}

export function RulesEditor(props: {
  name: string;
  defaultValue: readonly RuleIn[];
  /** The type's own id; null for a new type. */
  self: string | null;
  /** The workspace's other booking types. */
  types: readonly { id: string; name: string }[];
  /** The active plugins' rule kinds. */
  ruleKinds: readonly RuleKindChoice[];
  /** The fields of the organization's resource types, for the rules across resources. */
  resourceFields?: readonly ResourceFieldChoice[];
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const off = props.disabled ?? false;
  const next = useRef(props.defaultValue.length);
  const [rows, setRows] = useState<Row[]>(() =>
    props.defaultValue.map((rule, index) => ({ id: index, origin: index, kind: rule.kind, edited: false })),
  );
  const offered = KINDS.filter((kind) => kind !== 'plugin' || props.ruleKinds.length > 0);
  const [adding, setAdding] = useState<Kind>('duration');
  const addButton = useRef<HTMLButtonElement>(null);
  const known = new Set([...props.types.map((type) => type.id), ...(props.self ? [props.self] : [])]);
  const others = props.types.filter((type) => type.id !== props.self);
  const fields = props.resourceFields ?? [];
  const scopeFields = unique(fields.filter((field) => SCOPE_TYPES.has(field.type)));
  const principalsFields = unique(fields.filter((field) => field.type === 'principals'));

  const touch = (id: number) =>
    setRows((before) => before.map((row) => (row.id === id && !row.edited ? { ...row, edited: true } : row)));

  const add = () => {
    setRows((before) => [...before, { id: next.current++, origin: null, kind: adding, edited: true }]);
  };

  const remove = (id: number) => {
    setRows((before) => before.filter((row) => row.id !== id));
    addButton.current?.focus();
  };

  const body = (row: Row, at: string): ReactNode => {
    // MUI's list with a mouse has no event of the browser's for the row around it to hear.
    const touched = () => touch(row.id);
    const stored = row.origin === null ? undefined : props.defaultValue[row.origin];
    switch (row.kind) {
      case 'duration':
      case 'notice': {
        const rule = stored?.kind === row.kind ? stored : undefined;
        const unit: DurationUnit = row.kind === 'duration' ? 'hours' : 'days';
        const min = row.kind === 'duration' ? 'app.rules.atLeast' : 'app.rules.noticeMin';
        const max = row.kind === 'duration' ? 'app.rules.atMost' : 'app.rules.noticeMax';
        return (
          <>
            <Bound
              at={`${at}.min`}
              legend={t(min)}
              value={rule?.min ?? null}
              unit={unit}
              disabled={off}
              onChange={touched}
            />
            <Bound
              at={`${at}.max`}
              legend={t(max)}
              value={rule?.max ?? null}
              unit={unit}
              disabled={off}
              onChange={touched}
            />
            <OnViolation at={at} value={rule?.on_violation} disabled={off} onChange={touched} />
          </>
        );
      }
      case 'working_time': {
        const rule = stored?.kind === 'working_time' ? stored : undefined;
        return (
          <>
            <SelectField
              name={`${at}.scope`}
              label={t('app.rules.scope')}
              options={WORKING_TIME_SCOPES.map((value) => ({
                value,
                label: t(`app.rules.scope.${value}`),
              }))}
              defaultValue={rule?.scope ?? 'entire'}
              disabled={off}
              onChange={touched}
            />
            <OnViolation at={at} value={rule?.on_violation} disabled={off} onChange={touched} />
          </>
        );
      }
      case 'overlap': {
        const rule = stored?.kind === 'overlap' ? stored : undefined;
        return (
          <>
            <TypeChoices
              at={`${at}.booking_type_ids`}
              legend={t('app.rules.overlapWith')}
              ids={rule?.booking_type_ids ?? []}
              stored={rule !== undefined}
              self={props.self}
              others={others}
              known={known}
              disabled={off}
            />
            <OnViolation at={at} value={rule?.on_violation} disabled={off} onChange={touched} />
          </>
        );
      }
      case 'concurrent': {
        const rule = stored?.kind === 'concurrent' ? stored : undefined;
        const scope = rule?.scope ?? 'group';
        const saved =
          typeof scope === 'object' && !scopeFields.some((field) => field.key === scope.field) ? scope.field : null;
        // A field scope's value is the same before and after the resource types are read, so the browser keeps it
        // when the options change around it; only its label says "As saved" until then.
        const value = typeof scope === 'object' ? `field:${scope.field}` : scope;
        return (
          <>
            <Field
              name={`${at}.max`}
              label={t('app.rules.concurrentMax')}
              type="number"
              min="0"
              step="1"
              inputMode="numeric"
              defaultValue={rule?.max ?? 1}
              disabled={off}
            />
            <SelectField
              name={`${at}.scope`}
              label={t('app.rules.concurrentScope')}
              options={[
                { value: 'group', label: t('app.rules.concurrentScope.group') },
                { value: 'workspace', label: t('app.rules.concurrentScope.workspace') },
                ...scopeFields.map((field) => ({
                  value: `field:${field.key}`,
                  label: t('app.rules.concurrentScope.field', { label: field.label }),
                })),
                ...(saved !== null
                  ? [{ value: `field:${saved}`, label: t('app.rules.asSaved', { value: saved }) }]
                  : []),
              ]}
              defaultValue={value}
              disabled={off}
              onChange={touched}
            />
            <TypeChoices
              at={`${at}.booking_type_ids`}
              legend={t('app.rules.countedTypes')}
              ids={rule?.booking_type_ids ?? []}
              stored={rule !== undefined}
              self={props.self}
              others={others}
              known={known}
              disabled={off}
            />
            <OnViolation at={at} value={rule?.on_violation} disabled={off} onChange={touched} />
          </>
        );
      }
      case 'allowed_users': {
        const rule = stored?.kind === 'allowed_users' ? stored : undefined;
        const options = principalsFields.map((field) => ({ value: field.key, label: field.label }));
        if (rule && !principalsFields.some((field) => field.key === rule.field)) {
          options.push({ value: rule.field, label: t('app.rules.asSaved', { value: rule.field }) });
        }
        return (
          <>
            {options.length === 0 ? (
              <Notice kind="warning">{t('app.rules.noPrincipalsField')}</Notice>
            ) : (
              <SelectField
                name={`${at}.field`}
                label={t('app.rules.allowedField')}
                options={options}
                defaultValue={rule?.field ?? options[0]?.value}
                disabled={off}
                onChange={touched}
              />
            )}
            <SelectField
              name={`${at}.if_empty`}
              label={t('app.rules.ifEmpty')}
              options={(['anyone', 'no_one'] as const).map((choice) => ({
                value: choice,
                label: t(`app.rules.ifEmpty.${choice}`),
              }))}
              defaultValue={rule?.if_empty ?? 'anyone'}
              disabled={off}
              onChange={touched}
            />
            <OnViolation at={at} value={rule?.on_violation} disabled={off} onChange={touched} />
          </>
        );
      }
      case 'plugin': {
        const rule = stored?.kind === 'plugin' ? stored : undefined;
        if (rule && !props.ruleKinds.some((kind) => kind.name === rule.name)) {
          return (
            <>
              <Typography component="code" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
                {rule.name}
              </Typography>
              <Notice kind="warning">{t('app.rules.pluginOff')}</Notice>
            </>
          );
        }
        return (
          <>
            <PluginRule at={at} rule={rule} kinds={props.ruleKinds} disabled={off} onChange={touched} />
            <OnViolation at={at} value={rule?.on_violation} disabled={off} onChange={touched} />
          </>
        );
      }
    }
  };

  return (
    <FieldGroup name={props.name} legend={t('app.bookingTypes.rules')}>
      {rows.length === 0 && <Hint>{t('app.rules.none')}</Hint>}
      {rows.map((row, index) => {
        const at = `${props.name}.${index}`;
        return (
          <FieldGroup
            key={row.id}
            name={at}
            legend={t('app.rules.row', { n: index + 1, kind: t(`app.rules.kind.${row.kind}`) })}
            sx={FRAMED}
          >
            <RuleFields onInput={() => touch(row.id)} onChange={() => touch(row.id)}>
              <input type="hidden" name={`${at}.kind`} value={row.kind} />
              <input type="hidden" name={`${at}.origin`} value={row.origin ?? ''} />
              <input type="hidden" name={`${at}.edited`} value={row.edited ? '1' : ''} />
              {body(row, at)}
            </RuleFields>
            <Button disabled={off} onClick={() => remove(row.id)}>
              {t('app.rules.remove')}
            </Button>
          </FieldGroup>
        );
      })}
      <AddLine>
        <SelectField
          // Which kind to add is no part of what is saved: `rulesOf` reads the rows alone.
          name={`${props.name}.adding`}
          label={t('app.rules.newRule')}
          options={offered.map((kind) => ({ value: kind, label: t(`app.rules.kind.${kind}`) }))}
          value={adding}
          disabled={off}
          onChange={(value) => setAdding(offered.find((kind) => kind === value) ?? 'duration')}
        />
        <Button ref={addButton} disabled={off || rows.length >= MAX_RULES} onClick={add}>
          {t('app.rules.add')}
        </Button>
      </AddLine>
    </FieldGroup>
  );
}

/** Whether the admin changed the rules at all: a row edited, added, removed or moved. */
export function rulesTouched(data: FormData, name: string, storedLength: number): boolean {
  let count = 0;
  for (let index = 0; data.has(`${name}.${index}.kind`); index += 1) {
    count += 1;
    if (data.get(`${name}.${index}.edited`) === '1') return true;
    if (String(data.get(`${name}.${index}.origin`)) !== String(index)) return true;
  }
  return count !== storedLength;
}

export function rulesOf(
  data: FormData,
  name: string,
  stored: readonly RuleIn[],
  self: string | null,
  known: ReadonlySet<string>,
): RuleIn[] {
  const rules: RuleIn[] = [];
  const problems: { path: string[]; code: string }[] = [];
  const text = (key: string) => String(data.get(key) ?? '').trim();
  for (let index = 0; data.has(`${name}.${index}.kind`); index += 1) {
    const at = `${name}.${index}`;
    const origin = text(`${at}.origin`);
    const read = origin === '' ? undefined : stored[Number(origin)];
    const kind = text(`${at}.kind`) as Kind;
    const edited = text(`${at}.edited`) === '1';
    const onViolation = (text(`${at}.on_violation`) || 'reject') as 'reject' | 'warn';
    const count = rules.length;
    try {
      if (read && !edited) {
        if ((read.kind === 'overlap' || read.kind === 'concurrent') && read.booking_type_ids?.length) {
          rules.push({ ...read, booking_type_ids: keptIds(read.booking_type_ids, known, at) });
        } else {
          rules.push(read);
        }
        continue;
      }
      if (kind === 'duration' || kind === 'notice') {
        const old = read?.kind === kind ? read : undefined;
        const bound = (which: 'min' | 'max'): string | null => {
          const unit = text(`${at}.${which}.unit`);
          if (unit === 'saved') return old?.[which] ?? null;
          const amount = text(`${at}.${which}.amount`);
          if (amount === '') return null;
          if (!/^\d+$/.test(amount)) {
            problems.push({ path: [...at.split('.'), which], code: 'app.rules.wholeNumbers' });
            return null;
          }
          return joinDuration(Number(amount), unit as DurationUnit);
        };
        const before = problems.length;
        const min = bound('min');
        const max = bound('max');
        if (problems.length === before && min === null && max === null) {
          problems.push({ path: at.split('.'), code: 'app.rules.minOrMax' });
        }
        rules.push({ kind, min, max, on_violation: onViolation });
      } else if (kind === 'working_time') {
        const scope = WORKING_TIME_SCOPES.find((known) => known === text(`${at}.scope`)) ?? 'entire';
        rules.push({ kind, scope, on_violation: onViolation });
      } else if (kind === 'overlap') {
        const ids = typeIds(data, at, self, known);
        if (ids === null) {
          problems.push({ path: at.split('.'), code: 'app.rules.overlapNone' });
          continue;
        }
        rules.push({ kind, booking_type_ids: ids, on_violation: onViolation });
      } else if (kind === 'concurrent') {
        const max = text(`${at}.max`);
        const ids = typeIds(data, at, self, known);
        if (!/^\d+$/.test(max)) problems.push({ path: [...at.split('.'), 'max'], code: 'app.rules.wholeNumbers' });
        if (ids === null) problems.push({ path: at.split('.'), code: 'app.rules.overlapNone' });
        if (!/^\d+$/.test(max) || ids === null) continue;
        const chosen = text(`${at}.scope`);
        const scope: Schemas['ConcurrentRuleIn']['scope'] = chosen.startsWith('field:')
          ? { field: chosen.slice('field:'.length) }
          : chosen === 'workspace'
            ? 'workspace'
            : 'group';
        rules.push({ kind, max: Number(max), scope, booking_type_ids: ids, on_violation: onViolation });
      } else if (kind === 'allowed_users') {
        const field = text(`${at}.field`);
        if (field === '') {
          problems.push({ path: at.split('.'), code: 'app.rules.noPrincipalsField' });
          continue;
        }
        const ifEmpty = text(`${at}.if_empty`) === 'no_one' ? 'no_one' : 'anyone';
        rules.push({ kind, field, if_empty: ifEmpty, on_violation: onViolation });
      } else if (kind === 'plugin') {
        // A kind without settings gets none: what was typed for another one stays out.
        const settings = text(`${at}.plain`) === '' ? text(`${at}.params`) : '';
        let params: unknown = {};
        try {
          params = settings === '' ? {} : JSON.parse(settings);
        } catch {
          params = null;
        }
        if (params === null || typeof params !== 'object' || Array.isArray(params)) {
          problems.push({ path: [...at.split('.'), 'params'], code: 'app.rules.notAnObject' });
          continue;
        }
        rules.push({
          kind,
          name: text(`${at}.name`),
          params: params as Record<string, unknown>,
          on_violation: onViolation,
        });
      }
    } catch (error) {
      // keptIds' refusal: an overlap row its gone types would leave empty.
      if (error instanceof ApiProblem) {
        problems.push({ path: at.split('.'), code: 'app.goneIds.empty' });
        continue;
      }
      throw error;
    } finally {
      // A rule limited to resources (M10 spec §3.7) keeps them when its row is edited; the editor doesn't show them.
      const made = rules[count];
      if (edited && made && read && read.kind === made.kind && read.resource_ids?.length) {
        const sameName = !('name' in made) || ('name' in read && read.name === made.name); // a plugin's: its kind
        if (sameName) rules[count] = { ...made, resource_ids: read.resource_ids };
      }
    }
  }
  if (problems.length > 0) throw formProblem(problems);
  return rules;
}

/**
 * A row's chosen types: "This type" alone is the library's `[]`, with others it's the type's own id among them; null
 * when none is chosen. Types that no longer exist are left out.
 */
function typeIds(data: FormData, at: string, self: string | null, known: ReadonlySet<string>): string[] | null {
  const checked = data.getAll(`${at}.booking_type_ids`).map(String);
  const others = checked.filter((id) => id !== SELF && known.has(id));
  const mine = checked.includes(SELF);
  if (!mine && others.length === 0) return null;
  return others.length === 0 ? [] : [...(mine && self ? [self] : []), ...others];
}

/** Each key once, the first label kept: two resource types may define the same field. */
export function unique(fields: readonly ResourceFieldChoice[]): ResourceFieldChoice[] {
  const seen = new Set<string>();
  return fields.filter((field) => !seen.has(field.key) && seen.add(field.key) !== undefined);
}

/** `value` as JSON with every object's keys in order, at every depth. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** A rule with its defaults spelled out, for comparing. */
function normal(rule: RuleIn): string {
  const full: Record<string, unknown> = { on_violation: 'reject', ...rule };
  if (rule.kind === 'duration' || rule.kind === 'notice') {
    full.min = rule.min ?? null;
    full.max = rule.max ?? null;
  }
  if (rule.kind === 'working_time') full.scope = rule.scope ?? 'entire';
  if (rule.kind === 'overlap') full.booking_type_ids = rule.booking_type_ids ?? [];
  if (rule.kind === 'concurrent') {
    full.scope = rule.scope ?? 'group';
    full.booking_type_ids = rule.booking_type_ids ?? [];
  }
  if (rule.kind === 'allowed_users') full.if_empty = rule.if_empty ?? 'anyone';
  if (rule.kind === 'plugin') full.params = rule.params ?? {};
  return stable(full);
}

export function sameRules(a: readonly RuleIn[], b: readonly RuleIn[]): boolean {
  return a.length === b.length && a.every((rule, index) => normal(rule) === normal(b[index] as RuleIn));
}
