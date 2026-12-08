/**
 * A booking type's rules (part H2 plan, decision 6): rows of five kinds, added from "Add a rule" (up to the library's
 * 20) and removed with a button, each refused or allowed with a warning when broken. Length and notice bounds are a
 * whole number and a unit; a stored bound in no single unit is kept "As saved". Working time applies to the whole
 * booking or its start and end. "No overlap" names the types it can't overlap: "This type" alone is the library's
 * `[]`, with others it's the type's own id among them. A plugin rule is named from the active plugins' rule kinds,
 * with its settings as JSON; one whose plugin is off is kept as it is. A row nobody touched is sent as it was read,
 * except an overlap row's gone types (the Global Constraints). Controls are named by the body's paths
 * (`rules.2.max`), so the server's texts land where they belong.
 */
import type { Schemas } from '@open-scheduler/core';
import { type ReactNode, useId, useRef, useState } from 'react';
import { ApiProblem, unwrap } from '../api/problems';
import type { PluginOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { FieldGroup, SelectField, TextAreaField } from '../ui/field';
import { DURATION_UNITS, type DurationUnit, joinDuration, splitDuration } from './duration';
import { GoneNote, keptIds } from './gone-ids';
import { formProblem } from './refusal';

export type RuleIn =
  | Schemas['DurationRuleIn']
  | Schemas['NoticeRuleIn']
  | Schemas['WorkingTimeRuleIn']
  | Schemas['OverlapRuleIn']
  | Schemas['PluginRuleIn'];
type Kind = RuleIn['kind'];

/** The library's limit on a type's rules. */
export const MAX_RULES = 20;
const KINDS: readonly Kind[] = ['duration', 'notice', 'working_time', 'overlap', 'plugin'];
const SELF = 'self';

/** The active plugins' rule kinds, each under its plugin's name. */
export function useRuleKinds(): readonly { name: string; plugin: string }[] {
  const { library } = useClients();
  const plugins = useApi<PluginOut[]>((signal) => unwrap(library.GET('/v1/plugins', { signal })), [library]);
  return (plugins.data ?? []).flatMap((plugin) => plugin.rule_kinds.map((name) => ({ name, plugin: plugin.name })));
}

interface Row {
  /** React's key. */
  id: number;
  /** Its index among the stored rules, or null for a new one. */
  origin: number | null;
  kind: Kind;
  edited: boolean;
}

/** A length's or a notice's bound: a whole number and a unit, or the stored value "As saved". */
function Bound(props: { at: string; legend: string; value: string | null; unit: DurationUnit; disabled: boolean }) {
  const { t } = useI18n();
  const split = props.value ? splitDuration(props.value) : null;
  const saved = props.value && !split ? props.value : null;
  const [unit, setUnit] = useState<string>(saved ? 'saved' : (split?.unit ?? props.unit));
  const id = useId();
  return (
    <FieldGroup name={props.at} legend={props.legend} className="rule-bound">
      <div className="rule-bound-controls">
        <input
          id={`${id}-amount`}
          name={`${props.at}.amount`}
          type="number"
          min="0"
          step="1"
          inputMode="numeric"
          aria-label={t('app.rules.number')}
          defaultValue={split?.amount ?? ''}
          disabled={props.disabled || unit === 'saved'}
          hidden={unit === 'saved'}
        />
        <select
          name={`${props.at}.unit`}
          aria-label={t('app.rules.unit')}
          value={unit}
          disabled={props.disabled}
          onChange={(event) => setUnit(event.currentTarget.value)}
        >
          {saved && <option value="saved">{t('app.rules.asSaved', { value: saved })}</option>}
          {DURATION_UNITS.map((item) => (
            <option key={item} value={item}>
              {t(`app.rules.unit.${item}`)}
            </option>
          ))}
        </select>
      </div>
    </FieldGroup>
  );
}

function OnViolation(props: { at: string; value: string | undefined; disabled: boolean }) {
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
    />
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
  ruleKinds: readonly { name: string; plugin: string }[];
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
            <Bound at={`${at}.min`} legend={t(min)} value={rule?.min ?? null} unit={unit} disabled={off} />
            <Bound at={`${at}.max`} legend={t(max)} value={rule?.max ?? null} unit={unit} disabled={off} />
            <OnViolation at={at} value={rule?.on_violation} disabled={off} />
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
              options={(['entire', 'endpoints'] as const).map((value) => ({
                value,
                label: t(`app.rules.scope.${value}`),
              }))}
              defaultValue={rule?.scope ?? 'entire'}
              disabled={off}
            />
            <OnViolation at={at} value={rule?.on_violation} disabled={off} />
          </>
        );
      }
      case 'overlap': {
        const rule = stored?.kind === 'overlap' ? stored : undefined;
        const ids = rule?.booking_type_ids ?? [];
        const self = !rule || ids.length === 0 || (props.self !== null && ids.includes(props.self));
        const gone = ids.filter((id) => !known.has(id)).length;
        return (
          <>
            <FieldGroup name={`${at}.booking_type_ids`} legend={t('app.rules.overlapWith')}>
              <div className="choices">
                <label className="choice">
                  <input
                    type="checkbox"
                    name={`${at}.booking_type_ids`}
                    value={SELF}
                    defaultChecked={self}
                    disabled={off}
                  />{' '}
                  {t('app.rules.thisType')}
                </label>
                {props.self !== null &&
                  others.map((type) => (
                    <label key={type.id} className="choice">
                      <input
                        type="checkbox"
                        name={`${at}.booking_type_ids`}
                        value={type.id}
                        defaultChecked={ids.includes(type.id)}
                        disabled={off}
                      />{' '}
                      {type.name}
                    </label>
                  ))}
              </div>
              {props.self === null && <p className="field-hint">{t('app.rules.overlapNew')}</p>}
              <GoneNote count={gone} />
            </FieldGroup>
            <OnViolation at={at} value={rule?.on_violation} disabled={off} />
          </>
        );
      }
      case 'plugin': {
        const rule = stored?.kind === 'plugin' ? stored : undefined;
        if (rule && !props.ruleKinds.some((kind) => kind.name === rule.name)) {
          return (
            <>
              <p>
                <code>{rule.name}</code>
              </p>
              <p className="notice">{t('app.rules.pluginOff')}</p>
            </>
          );
        }
        return (
          <>
            <SelectField
              name={`${at}.name`}
              label={t('app.rules.pluginRule')}
              options={props.ruleKinds.map((kind) => ({ value: kind.name, label: kind.name, group: kind.plugin }))}
              defaultValue={rule?.name ?? props.ruleKinds[0]?.name}
              disabled={off}
            />
            <TextAreaField
              name={`${at}.params`}
              label={t('app.rules.params')}
              rows={3}
              spellCheck={false}
              defaultValue={JSON.stringify(rule?.params ?? {}, null, 2)}
              disabled={off}
            />
            <OnViolation at={at} value={rule?.on_violation} disabled={off} />
          </>
        );
      }
    }
  };

  return (
    <FieldGroup name={props.name} legend={t('app.bookingTypes.rules')} className="rules">
      {rows.length === 0 && <p className="field-hint">{t('app.rules.none')}</p>}
      {rows.map((row, index) => {
        const at = `${props.name}.${index}`;
        return (
          <FieldGroup
            key={row.id}
            name={at}
            legend={t('app.rules.row', { n: index + 1, kind: t(`app.rules.kind.${row.kind}`) })}
            className="rule"
          >
            <div onInput={() => touch(row.id)} onChange={() => touch(row.id)}>
              <input type="hidden" name={`${at}.kind`} value={row.kind} />
              <input type="hidden" name={`${at}.origin`} value={row.origin ?? ''} />
              <input type="hidden" name={`${at}.edited`} value={row.edited ? '1' : ''} />
              {body(row, at)}
            </div>
            <button type="button" className="button" disabled={off} onClick={() => remove(row.id)}>
              {t('app.rules.remove')}
            </button>
          </FieldGroup>
        );
      })}
      <div className="rule-add">
        <select
          aria-label={t('app.rules.newRule')}
          value={adding}
          disabled={off}
          onChange={(event) => setAdding(event.currentTarget.value as Kind)}
        >
          {offered.map((kind) => (
            <option key={kind} value={kind}>
              {t(`app.rules.kind.${kind}`)}
            </option>
          ))}
        </select>
        <button
          ref={addButton}
          type="button"
          className="button"
          disabled={off || rows.length >= MAX_RULES}
          onClick={add}
        >
          {t('app.rules.add')}
        </button>
      </div>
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
    try {
      if (read && !edited) {
        if (read.kind === 'overlap' && read.booking_type_ids?.length) {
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
        const scope = text(`${at}.scope`) === 'endpoints' ? 'endpoints' : 'entire';
        rules.push({ kind, scope, on_violation: onViolation });
      } else if (kind === 'overlap') {
        const checked = data.getAll(`${at}.booking_type_ids`).map(String);
        const others = checked.filter((id) => id !== SELF && known.has(id));
        const mine = checked.includes(SELF);
        if (!mine && others.length === 0) {
          problems.push({ path: at.split('.'), code: 'app.rules.overlapNone' });
          continue;
        }
        const ids = others.length === 0 ? [] : [...(mine && self ? [self] : []), ...others];
        rules.push({ kind, booking_type_ids: ids, on_violation: onViolation });
      } else if (kind === 'plugin') {
        const settings = text(`${at}.params`);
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
    }
  }
  if (problems.length > 0) throw formProblem(problems);
  return rules;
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
  if (rule.kind === 'plugin') full.params = rule.params ?? {};
  return stable(full);
}

export function sameRules(a: readonly RuleIn[], b: readonly RuleIn[]): boolean {
  return a.length === b.length && a.every((rule, index) => normal(rule) === normal(b[index] as RuleIn));
}
