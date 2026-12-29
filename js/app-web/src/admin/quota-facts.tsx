/** What a quota is set to, on its page: its form's settings under the form's names. */
import type { ReactNode } from 'react';
import type { BookingTypeOut, QuotaOut, ResourceTypeOut } from '../api/types';
import { useI18n } from '../i18n/provider';
import { Facts } from '../reads/describe';
import { formatAmount, formatDay } from './numbers';
import { balancesText, carryOverOf, countsTime, dateFields, proRateOf, simpleExpiry, yearly } from './quota-settings';
import type { Subjects } from './quota-subjects';

const LENGTHS = { D: 'day', W: 'week', M: 'month', Y: 'year' } as const;

/** One setting; several lines for one that has parts of its own. */
function Fact(props: { name: string; children: ReactNode | readonly string[] }) {
  const lines = Array.isArray(props.children) ? (props.children as readonly string[]) : [props.children];
  return (
    <>
      <dt>{props.name}</dt>
      {lines.map((line) => (
        <dd key={String(line)}>{line}</dd>
      ))}
    </>
  );
}

export function QuotaFacts(props: {
  quota: QuotaOut;
  types: readonly BookingTypeOut[];
  resourceTypes: readonly ResourceTypeOut[];
  /** Names the groups of a quota per group; null until they are read, without any where the reader may not. */
  subjects: Subjects | null;
}) {
  const { t, tag } = useI18n();
  const { quota } = props;
  const dated = quota.counted_days ?? [];
  const always = props.types
    .filter(
      (type) => quota.booking_type_ids.includes(type.id) && !dated.some((days) => days.booking_type_id === type.id),
    )
    .map((type) => type.name);
  // A type that counts on some days only is a line of its own, also after it left: its usage of those days stays.
  const counted = [
    ...(always.length > 0 ? [always.join(', ')] : []),
    ...props.types.flatMap((type) =>
      dated
        .filter((days) => days.booking_type_id === type.id)
        .map(({ counts_from: from, counts_until: until }) => {
          const which = from && until ? 'between' : from ? 'from' : 'until';
          return t(`app.quotas.bookingTypes.${which}`, {
            name: type.name,
            from: from ? formatDay(from, tag) : '',
            until: until ? formatDay(until, tag) : '',
          });
        }),
    ),
  ];
  const part = (label: string, value: string) => t('app.quotas.part', { name: t(label), value });
  const { seen } = dateFields(props.resourceTypes, []);
  const field = (key: string) => seen.get(key) ?? t('app.quotas.asSavedField', { value: key });

  const carryOver = (): string[] => {
    const set = carryOverOf(quota.carry_over);
    if (!set) return [t('app.no')];
    const lines: string[] = [];
    if (set.max !== null) lines.push(part('app.quotas.carryOver.max', formatAmount(set.max, tag)));
    if (set.expires_after !== null) {
      const simple = simpleExpiry(set.expires_after);
      const words = simple
        ? new Intl.NumberFormat(tag, { style: 'unit', unit: LENGTHS[simple.unit], unitDisplay: 'long' })
        : null;
      lines.push(
        part('app.quotas.carryOver.expires', simple && words ? words.format(simple.count) : set.expires_after),
      );
    }
    return lines.length > 0 ? lines : [t('app.quotas.carryOver.whole')];
  };

  const proRate = (): string[] => {
    const set = proRateOf(quota.pro_rate);
    if (!set) return [t('app.no')];
    return [
      ...(set.start_field ? [part('app.quotas.proRate.start', field(set.start_field))] : []),
      ...(set.end_field ? [part('app.quotas.proRate.end', field(set.end_field))] : []),
      part('app.quotas.proRate.by', t(`app.quotas.proRate.by.${set.by}`)),
      ...(set.part_time_days ? [part('app.quotas.proRate.partTime', formatAmount(set.part_time_days, tag))] : []),
      part('app.quotas.proRate.round', t(`app.quotas.proRate.round.${set.round}`)),
    ];
  };

  const groups = quota.per === 'group' ? (props.subjects?.options ?? []).map((group) => group.label) : [];
  const month = new Date(Date.UTC(2026, quota.year_start_month - 1, 1));
  return (
    <Facts>
      <Fact name={t('app.quotas.bookingTypes')}>{counted.length > 0 ? counted : t('app.quotas.noValue')}</Fact>
      <Fact name={t('app.quotas.unit')}>{t(`app.quotas.unit.${quota.unit}`)}</Fact>
      {countsTime(quota.unit) && (
        <Fact name={t('app.quotas.weight')}>{t(`app.quotas.weight.${quota.weight ?? 'time'}`)}</Fact>
      )}
      <Fact name={t('app.quotas.per')}>{t(`app.quotas.per.${quota.per}`)}</Fact>
      {groups.length > 0 && <Fact name={t('app.quotas.groups')}>{groups.join(', ')}</Fact>}
      <Fact name={t('app.quotas.period')}>{t(`app.quotas.period.${quota.period}`)}</Fact>
      {yearly(quota.period) && (
        <Fact name={t('app.quotas.yearStart')}>
          {new Intl.DateTimeFormat(tag, { month: 'long', timeZone: 'UTC' }).format(month)}
        </Fact>
      )}
      <Fact name={t('app.quotas.allowance')}>
        {quota.allowance === null ? t('app.quotas.onlyGrants') : formatAmount(quota.allowance, tag)}
      </Fact>
      <Fact name={t('app.quotas.onExceed')}>{t(`app.quotas.onExceed.${quota.on_exceed}`)}</Fact>
      <Fact name={t('app.quotas.carryOver')}>{carryOver()}</Fact>
      {quota.per === 'resource' && <Fact name={t('app.quotas.proRate')}>{proRate()}</Fact>}
      <Fact name={t('app.quotas.balancesVisible')}>{t(balancesText(quota.balances ?? 'everyone', quota.per))}</Fact>
      {quota.description && <Fact name={t('app.quotas.description')}>{quota.description}</Fact>}
    </Facts>
  );
}
