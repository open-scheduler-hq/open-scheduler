/**
 * A quota's settings over time: carry-over (at most how much, expiring after how long), pro-rating
 * by the first and last day employed (date fields of the organization's resource types, for a quota per resource),
 * counting hours by share (set on create only) and whose balances show. A stored value the lists don't offer (an
 * expiry such as `P1Y2M`, a field no resource type has any more) stays as saved until the admin picks another.
 */
import { useState } from 'react';
import type { QuotaOut, ResourceTypeOut } from '../api/types';
import { useI18n } from '../i18n/provider';
import { CheckboxField, Field, FieldGroup, SelectField } from '../ui/field';
import { Extra } from './editor-row';
import { formProblem } from './refusal';

type CarryOver = Required<NonNullable<QuotaOut['carry_over']>>;
type ProRate = Required<NonNullable<QuotaOut['pro_rate']>>;

/** The settings' part of a quota's body or patch. */
export interface SettingsBody {
  carry_over?: CarryOver | null;
  pro_rate?: ProRate | null;
  weight?: (typeof WEIGHTS)[number];
  balances?: (typeof BALANCES)[number];
}

const EXPIRY_UNITS = ['Y', 'M', 'W', 'D'] as const;
const BY = ['full_months', 'months_15', 'days'] as const;
const ROUNDS = ['none', 'up_half_day', 'half_up_half_day', 'half_or_more_up', 'up_day'] as const;
const WEIGHTS = ['time', 'share'] as const;
const BALANCES = ['everyone', 'own'] as const;
const SAVED = 'saved';

/** Units a quota may count by share in (M8 spec §4.4). */
export function countsTime(unit: string): boolean {
  return unit === 'hours' || unit === 'working_hours';
}

/** Whether a period starts its year in a chosen month. */
export function yearly(period: string): boolean {
  return period === 'year' || period === 'quarter';
}

/** An expiry as the form has it, a number of one unit (`P3M`); null for another, such as `P1Y2M`. */
export function simpleExpiry(expiry: string): { count: number; unit: (typeof EXPIRY_UNITS)[number] } | null {
  const found = /^P(\d+)([YMWD])$/.exec(expiry);
  return found ? { count: Number(found[1]), unit: pick(found[2] ?? '', EXPIRY_UNITS, 'M') } : null;
}

export function proRateOf(value: Partial<ProRate> | null | undefined): ProRate | null {
  if (!value) return null;
  return {
    start_field: value.start_field ?? null,
    end_field: value.end_field ?? null,
    by: value.by ?? 'full_months',
    part_time_days: value.part_time_days ?? null,
    round: value.round ?? 'half_or_more_up',
  };
}

export function carryOverOf(value: Partial<CarryOver> | null | undefined): CarryOver | null {
  if (!value) return null;
  return { max: value.max ?? null, expires_after: value.expires_after ?? null };
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function pick<T extends string>(value: string, choices: readonly T[], fallback: T): T {
  return (choices as readonly string[]).includes(value) ? (value as T) : fallback;
}

/**
 * The settings' part of a new quota's body (only what isn't the server's default) or of a patch (only what changed);
 * throws the form's problems. `unit` and `per` are the quota's.
 */
export function settingsBody(data: FormData, stored: QuotaOut | null, unit: string, per: string): SettingsBody {
  const text = (name: string) => String(data.get(name) ?? '').trim();
  const problems: { path: string[]; code: string }[] = [];
  let carryOver: CarryOver | null = null;
  if (data.get('carry_over') === 'on') {
    const most = text('carry_over_max');
    const max = most === '' ? null : Number(most);
    if (max !== null && (!Number.isFinite(max) || max < 0)) {
      problems.push({ path: ['carry_over_max'], code: 'app.quotas.allowanceInvalid' });
    }
    const expiryUnit = text('carry_over_expiry_unit');
    const count = text('carry_over_expiry');
    let expires: string | null = null;
    if (expiryUnit === SAVED) expires = stored?.carry_over?.expires_after ?? null;
    else if (count !== '') {
      const n = Number(count);
      if (!Number.isInteger(n) || n < 1)
        problems.push({ path: ['carry_over_expiry'], code: 'app.quotas.expiryInvalid' });
      else expires = `P${n}${pick(expiryUnit, EXPIRY_UNITS, 'M')}`;
    }
    carryOver = { max, expires_after: expires };
  }
  let proRate: ProRate | null = null;
  if (per === 'resource' && data.get('pro_rate') === 'on') {
    const start = text('pro_rate_start') || null;
    const end = text('pro_rate_end') || null;
    if (!start && !end) problems.push({ path: ['pro_rate_start'], code: 'app.quotas.proRateField' });
    const days = text('pro_rate_part_time');
    const partTime = days === '' ? null : Number(days);
    if (partTime !== null && (!Number.isInteger(partTime) || partTime < 1 || partTime > 7)) {
      problems.push({ path: ['pro_rate_part_time'], code: 'app.quotas.partTimeInvalid' });
    }
    proRate = {
      start_field: start,
      end_field: end,
      by: pick(text('pro_rate_by'), BY, 'full_months'),
      part_time_days: partTime,
      round: pick(text('pro_rate_round'), ROUNDS, 'half_or_more_up'),
    };
  }
  if (problems.length > 0) throw formProblem(problems);
  const balances = pick(text('balances'), BALANCES, 'everyone');
  if (!stored) {
    const weight = pick(text('weight'), WEIGHTS, 'time');
    return {
      ...(carryOver ? { carry_over: carryOver } : {}),
      ...(proRate ? { pro_rate: proRate } : {}),
      ...(countsTime(unit) && weight !== 'time' ? { weight } : {}),
      ...(balances !== 'everyone' ? { balances } : {}),
    };
  }
  const changes: SettingsBody = {};
  if (!same(carryOver, carryOverOf(stored.carry_over))) changes.carry_over = carryOver;
  if (stored.per === 'resource' && !same(proRate, proRateOf(stored.pro_rate))) changes.pro_rate = proRate;
  if (balances !== (stored.balances ?? 'everyone')) changes.balances = balances;
  return changes;
}

/** The date fields of the resource types, once each by key, and a stored one that's gone, as saved. */
export function dateFields(types: readonly ResourceTypeOut[], stored: readonly (string | null | undefined)[]) {
  const seen = new Map<string, string>();
  for (const type of types) {
    for (const field of type.field_defs) {
      if (field.type === 'date' && !seen.has(field.key)) seen.set(field.key, `${field.label} (${type.name})`);
    }
  }
  return { seen, gone: stored.filter((key): key is string => !!key && !seen.has(key)) };
}

/** The text of whose balances show: a group's own are its members'. */
export function balancesText(balances: (typeof BALANCES)[number], per: string): string {
  return `app.quotas.balancesVisible.${balances === 'own' && per === 'group' ? 'members' : balances}`;
}

export function QuotaSettings(props: {
  quota: QuotaOut | null;
  unit: string;
  per: string;
  resourceTypes: readonly ResourceTypeOut[];
  disabled: boolean;
}) {
  const { t } = useI18n();
  const { quota, disabled } = props;
  const [carry, setCarry] = useState(Boolean(quota?.carry_over));
  const [prorate, setProrate] = useState(Boolean(quota?.pro_rate));
  const expiry = quota?.carry_over?.expires_after ?? null;
  const simple = expiry ? simpleExpiry(expiry) : null;
  const unitOptions = [
    ...EXPIRY_UNITS.map((value) => ({ value, label: t(`app.quotas.expiry.${value}`) })),
    ...(expiry && !simple ? [{ value: SAVED, label: t('app.quotas.asSavedValue', { value: expiry }) }] : []),
  ];
  const stored = proRateOf(quota?.pro_rate);
  const { seen, gone } = dateFields(props.resourceTypes, [stored?.start_field, stored?.end_field]);
  const fieldOptions = [
    { value: '', label: t('app.quotas.proRate.noField') },
    ...[...seen].map(([value, label]) => ({ value, label })),
    ...gone.map((value) => ({ value, label: t('app.quotas.asSavedField', { value }) })),
  ];
  return (
    <>
      <FieldGroup name="carry_over" legend={t('app.quotas.carryOver')}>
        <CheckboxField
          name="carry_over"
          label={t('app.quotas.carryOver.on')}
          defaultChecked={carry}
          disabled={disabled}
          onChange={setCarry}
        />
        <Extra hidden={!carry}>
          <Field
            name="carry_over_max"
            label={t('app.quotas.carryOver.max')}
            hint={t('app.quotas.carryOver.maxHint')}
            type="number"
            min="0"
            step="any"
            inputMode="decimal"
            defaultValue={quota?.carry_over?.max ?? ''}
            disabled={disabled}
          />
          <Field
            name="carry_over_expiry"
            label={t('app.quotas.carryOver.expires')}
            hint={t('app.quotas.carryOver.expiresHint')}
            type="number"
            min="1"
            step="1"
            inputMode="numeric"
            defaultValue={simple?.count ?? ''}
            disabled={disabled}
          />
          <SelectField
            name="carry_over_expiry_unit"
            label={t('app.quotas.carryOver.expiryUnit')}
            options={unitOptions}
            defaultValue={simple?.unit ?? (expiry ? SAVED : 'M')}
            disabled={disabled}
          />
        </Extra>
      </FieldGroup>
      {props.per === 'resource' && (
        <FieldGroup name="pro_rate" legend={t('app.quotas.proRate')}>
          <CheckboxField
            name="pro_rate"
            label={t('app.quotas.proRate.on')}
            hint={t('app.quotas.proRate.hint')}
            defaultChecked={prorate}
            disabled={disabled}
            onChange={setProrate}
          />
          <Extra hidden={!prorate}>
            <SelectField
              name="pro_rate_start"
              label={t('app.quotas.proRate.start')}
              options={fieldOptions}
              defaultValue={stored?.start_field ?? ''}
              disabled={disabled}
            />
            <SelectField
              name="pro_rate_end"
              label={t('app.quotas.proRate.end')}
              options={fieldOptions}
              defaultValue={stored?.end_field ?? ''}
              disabled={disabled}
            />
            <SelectField
              name="pro_rate_by"
              label={t('app.quotas.proRate.by')}
              options={BY.map((value) => ({ value, label: t(`app.quotas.proRate.by.${value}`) }))}
              defaultValue={stored?.by ?? 'full_months'}
              disabled={disabled}
            />
            <Field
              name="pro_rate_part_time"
              label={t('app.quotas.proRate.partTime')}
              hint={t('app.quotas.proRate.partTimeHint')}
              type="number"
              min="1"
              max="7"
              step="1"
              inputMode="numeric"
              defaultValue={stored?.part_time_days ?? ''}
              disabled={disabled}
            />
            <SelectField
              name="pro_rate_round"
              label={t('app.quotas.proRate.round')}
              options={ROUNDS.map((value) => ({ value, label: t(`app.quotas.proRate.round.${value}`) }))}
              defaultValue={stored?.round ?? 'half_or_more_up'}
              disabled={disabled}
            />
          </Extra>
        </FieldGroup>
      )}
      {countsTime(props.unit) && (
        <SelectField
          name="weight"
          label={t('app.quotas.weight')}
          hint={quota ? t('app.quotas.fixed') : t('app.quotas.weight.hint')}
          options={WEIGHTS.map((value) => ({ value, label: t(`app.quotas.weight.${value}`) }))}
          defaultValue={quota?.weight ?? 'time'}
          disabled={disabled || quota !== null}
        />
      )}
      <SelectField
        name="balances"
        label={t('app.quotas.balancesVisible')}
        options={BALANCES.map((value) => ({ value, label: t(balancesText(value, props.per)) }))}
        defaultValue={quota?.balances ?? 'everyone'}
        disabled={disabled}
      />
    </>
  );
}
