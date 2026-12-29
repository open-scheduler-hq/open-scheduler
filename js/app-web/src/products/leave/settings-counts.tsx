/**
 * What a leave type counts against, in Leave's Settings (M10 spec §5.2, §5.3): an allowance that is there, a new one of
 * its own, or none. A change counts for the whole leave year, also leave that is booked or taken, so the server is asked
 * first what it does (`dry_run`), and the reader before it is saved.
 */
import { useState } from 'react';
import { formatDay } from '../../admin/numbers';
import { formProblem } from '../../admin/refusal';
import type { components } from '../../api/products-schema';
import type { BookingTypeOut, QuotaOut } from '../../api/types';
import { useI18n } from '../../i18n/provider';
import { Field, SelectField } from '../../ui/field';
import { Hint } from '../../ui/hint';
import { CarryOverFields, carryOverTyped, type Problems } from './carry-over';
import { type LeaveData, VACATION_DAYS } from './data';
import { daysTyped, MOST_DAYS } from './settings-allowances';

export type CountsAgainst = components['schemas']['CountsAgainst'];
export type CountsAgainstOut = components['schemas']['CountsAgainstOut'];
type Translate = (code: string, params?: Record<string, unknown>) => string;

/** The allowances the type counts against: one, unless Advanced made it several. */
const countedBy = (data: LeaveData, type: BookingTypeOut | null): QuotaOut[] =>
  type ? data.quotas.filter((quota) => quota.booking_type_ids.includes(type.id)) : [];

/** Whether the allowance is this type's alone; the vacation's is everybody's. */
const isOwn = (quota: QuotaOut, type: BookingTypeOut) =>
  quota.external_id !== VACATION_DAYS && quota.booking_type_ids.every((id) => id === type.id);

/** The allowance of the type's own that is named after it, which is renamed with it; null without one. */
export const namedAfter = (data: LeaveData, type: BookingTypeOut) =>
  data.quotas.find((quota) => quota.name === type.name && isOwn(quota, type)) ?? null;

const listed = (names: readonly string[], tag: string) =>
  new Intl.ListFormat(tag, { type: 'conjunction' }).format(names);

const namesOf = (quotas: readonly QuotaOut[], tag: string) =>
  listed(
    quotas.map((quota) => quota.name),
    tag,
  );

/** What the types' list says of it; null for a type that counts against nothing. */
export function countsFact(data: LeaveData, type: BookingTypeOut, t: Translate, tag: string): string | null {
  const counted = countedBy(data, type);
  if (counted.length === 0) return null;
  if (counted.every((quota) => isOwn(quota, type))) return t('app.leave.settings.fact.own');
  return t('app.leave.settings.fact.counts', { names: namesOf(counted, tag) });
}

const NONE = 'none';
const OWN = 'own';
/** Several, which only Advanced can choose: it stays until something else is picked. */
const SEVERAL = 'several';

function chosenNow(data: LeaveData, type: BookingTypeOut | null): string {
  const counted = countedBy(data, type);
  return counted.length > 1 ? SEVERAL : (counted[0]?.id ?? NONE);
}

/** What the form wants the type to count against, null when that is stored already; throws the form's problems. */
export function countsTyped(form: FormData, data: LeaveData, type: BookingTypeOut | null): CountsAgainst | null {
  const picked = String(form.get('counts') ?? '');
  if (picked === chosenNow(data, type)) return null;
  if (picked !== OWN) return { quota_id: picked === NONE ? null : picked, own: null };
  const problems: Problems = [];
  const amount = daysTyped(form.get('own_amount'));
  if (amount === null) problems.push({ path: ['own_amount'], code: 'app.leave.settings.amountInvalid' });
  const carryOver = carryOverTyped(form, null, problems);
  if (problems.length > 0) throw formProblem(problems);
  // The type's name as it is typed: the type gets it in the same save, after the question.
  const name = (type && String(form.get('name') ?? '').trim()) || null;
  return { quota_id: null, own: { name, amount: amount ?? 0, carry_over: carryOver } };
}

/** "Counts against", with what a new allowance needs. */
export function CountsField(props: { data: LeaveData; type: BookingTypeOut | null }) {
  const { t, tag } = useI18n();
  const { data, type } = props;
  const now = chosenNow(data, type);
  const [picked, setPicked] = useState(now);
  const counted = countedBy(data, type);
  const has = type !== null && counted.some((quota) => isOwn(quota, type));
  return (
    <>
      {/* With its field, so that the line takes no room while it says nothing. */}
      <div>
        <SelectField
          name="counts"
          label={t('app.leave.settings.counts')}
          options={[
            ...(now === SEVERAL
              ? [
                  {
                    value: SEVERAL,
                    label: t('app.leave.settings.counts.several', { names: namesOf(counted, tag) }),
                  },
                ]
              : []),
            ...data.quotas.map((quota) => ({
              value: quota.id,
              label: type && isOwn(quota, type) ? t('app.leave.settings.counts.its', { name: quota.name }) : quota.name,
            })),
            ...(has ? [] : [{ value: OWN, label: t('app.leave.settings.counts.own') }]),
            { value: NONE, label: t('app.leave.settings.counts.none') },
          ]}
          value={picked}
          onChange={setPicked}
        />
        <Hint role="status">{type && picked !== now ? t('app.leave.settings.countsAtOnce') : null}</Hint>
      </div>
      {picked === OWN && (
        <>
          <Field
            name="own_amount"
            label={t('app.leave.settings.ownDays')}
            hint={t('app.leave.settings.ownDaysHint')}
            type="number"
            inputMode="decimal"
            min={0}
            max={MOST_DAYS}
            step="any"
            required
          />
          <CarryOverFields stored={null} />
        </>
      )}
    </>
  );
}

/** Whether a change does anything that has to be said before it is saved. */
export const matters = (does: CountsAgainstOut) =>
  Boolean(does.joins) || does.leaves.length > 0 || does.deletes.length > 0;

/** The people named before "and … more". */
const NAMED = 5;

/** What a change does, in sentences. */
export function whatItDoes(does: CountsAgainstOut, t: Translate, tag: string): string[] {
  const { joins, over } = does;
  const amount = (value: number, unit: string) => t('ui.balances.amount', { amount: value, unit });
  const counted = (item: NonNullable<typeof joins>) => ({
    name: item.name,
    amount: amount(item.amount, item.unit),
    people: item.people,
    since: item.since ? formatDay(item.since, tag) : '',
    dated: item.since ? 'yes' : 'no',
  });
  const who = over.slice(0, NAMED).map((item) => {
    const said = { name: item.name, amount: amount(item.amount, joins?.unit ?? 'days') };
    return item.since === (joins?.since ?? null)
      ? t('app.leave.settings.over', said)
      : t('app.leave.settings.overLater', { ...said, day: item.since ? formatDay(item.since, tag) : '' });
  });
  const kept = [...(joins ? [joins] : []), ...does.leaves]; // one that is deleted isn't among them
  const names = kept.map((item) => t('app.leave.settings.yearsBefore.name', { name: item.name }));
  return [
    ...(joins ? [t('app.leave.settings.joins', counted(joins))] : []),
    ...does.leaves.map((item) => t('app.leave.settings.leaves', counted(item))),
    ...(who.length > 0
      ? [t('app.leave.settings.overAll', { people: who.join(', '), more: over.length - who.length })]
      : []),
    ...(kept.length > 0 ? [t('app.leave.settings.yearsBefore', { names: listed(names, tag) })] : []),
    ...does.deletes.map((item) => t('app.leave.settings.deletes', { ...item })),
    ...(does.deletes.length > 0 ? [t('app.leave.settings.deletesHint')] : []),
  ];
}
