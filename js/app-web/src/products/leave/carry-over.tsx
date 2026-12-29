/**
 * What carries over into the next leave year, as Leave's Settings ask for it (M10 spec §5.3): whether anything does, at
 * most how many days, and when they expire. For an allowance that is there, and for a new one of a leave type's own.
 */
import { useState } from 'react';
import type { QuotaOut } from '../../api/types';
import { useI18n } from '../../i18n/provider';
import { CheckboxField, Field, SelectField } from '../../ui/field';
import { daysTyped } from './settings-allowances';

export type CarryOver = NonNullable<QuotaOut['carry_over']>;
/** What a form finds wrong itself, for `formProblem`. */
export type Problems = { path: string[]; code: string }[];

const MONTHS = /^P(\d+)M$/;
type Expiry = 'never' | 'months' | 'saved';

const expiryOf = (stored: string | null): Expiry =>
  stored === null ? 'never' : MONTHS.test(stored) ? 'months' : 'saved';

/** A field's name where the form has several of its kind: those of one allowance share its `path`. */
const named = (path: readonly string[], key: string) => [...path, key].join('.');

export const sameCarryOver = (a: CarryOver | null, b: CarryOver | null) =>
  a === null || b === null
    ? a === b
    : (a.max ?? null) === (b.max ?? null) && (a.expires_after ?? null) === (b.expires_after ?? null);

/** What the fields say, null for nothing; what is wrong goes into `problems`. An expiry in days is kept as stored. */
export function carryOverTyped(
  form: FormData,
  stored: CarryOver | null,
  problems: Problems,
  path: readonly string[] = [],
): CarryOver | null {
  const typed = (key: string) => form.get(named(path, key));
  if (typed('carry_over') !== 'on') return null;
  const most = String(typed('carry_max') ?? '').trim();
  const max = most === '' ? null : daysTyped(most);
  if (most !== '' && max === null) {
    problems.push({ path: [...path, 'carry_max'], code: 'app.leave.settings.amountInvalid' });
  }
  if (typed('expires') === 'never') return { max, expires_after: null };
  if (typed('expires') !== 'months') return { max, expires_after: stored?.expires_after ?? null };
  const months = Number(typed('expires_months'));
  if (!Number.isInteger(months) || months < 1) {
    problems.push({ path: [...path, 'expires_months'], code: 'app.quotas.expiryInvalid' });
  }
  return { max, expires_after: `P${months}M` };
}

export function CarryOverFields(props: { stored: CarryOver | null; path?: readonly string[] }) {
  const { t } = useI18n();
  const { stored, path = [] } = props;
  const expiry = stored?.expires_after ?? null;
  const [carries, setCarries] = useState(stored !== null);
  const [expires, setExpires] = useState<Expiry>(expiryOf(expiry));
  const choices: Expiry[] = expiryOf(expiry) === 'saved' ? ['never', 'months', 'saved'] : ['never', 'months'];
  return (
    <>
      <CheckboxField
        name={named(path, 'carry_over')}
        label={t('app.leave.settings.carryOver')}
        defaultChecked={carries}
        onChange={setCarries}
      />
      {carries && (
        <>
          <Field
            name={named(path, 'carry_max')}
            label={t('app.leave.settings.carryMax')}
            hint={t('app.leave.settings.carryMaxHint')}
            type="number"
            min={0}
            step="any"
            defaultValue={stored?.max ?? ''}
          />
          <SelectField
            name={named(path, 'expires')}
            label={t('app.leave.settings.expires')}
            options={choices.map((value) => ({
              value,
              label: t(`app.leave.settings.expires.${value}`, { value: expiry ?? '' }),
            }))}
            value={expires}
            onChange={(value) => setExpires(value as Expiry)}
          />
          {expires === 'months' && (
            <Field
              name={named(path, 'expires_months')}
              label={t('app.leave.settings.months')}
              type="number"
              min={1}
              required
              defaultValue={MONTHS.exec(expiry ?? '')?.[1] ?? ''}
            />
          )}
        </>
      )}
    </>
  );
}
