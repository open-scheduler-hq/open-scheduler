/**
 * A quota's balances: one row per subject for the period that contains a date, today in the
 * workspace's zone unless the admin picks another, 200 a page with "Show more"; each row's allowance, granted,
 * deducted, used, requested and remaining in the UI's locale, and what expires when. The numbers add up: what is
 * requested stands in its own column alone. Whose each row is comes from
 * `Subjects` (decision 8); one not found keeps its id in the row's title. A pro-rated allowance shows the full one beside
 * it ("13 of 30"), and a quota per resource can show one resource alone, to preview its pro-rated allowance once the
 * quota's settings are saved, as one per group can show one group.
 */
import { styled } from '@mui/material/styles';
import { usedWithoutRequested } from '@open-scheduler/core';
import { useState } from 'react';
import { unwrap } from '../api/problems';
import type { BalanceOut, QuotaOut } from '../api/types';
import { usePaged } from '../api/use-paged';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { DayField } from '../ui/day-field';
import { Empty } from '../ui/empty';
import { SelectField } from '../ui/field';
import { Filters } from '../ui/filters';
import { Loaded, ShowMore } from '../ui/loaded';
import { ListCell, ListRow, ListTable } from '../ui/table';
import { formatAmount, formatDay } from './numbers';
import type { Subjects } from './quota-subjects';
import { todayIn } from './zoned';

const BALANCES_PAGE = 200;
const NUMBERS = ['allowance', 'granted', 'deducted', 'used', 'requested', 'remaining'] as const;

/** Many columns: each header stays on one line, never broken in a word; what is wider moves sideways in its frame. */
const Listing = styled(ListTable)({ '& thead th': { whiteSpace: 'nowrap' } });

export function Balances(props: {
  quota: QuotaOut;
  zone: string;
  subjects: Subjects | null;
  /** Changes when a grant or an allowance changed: the balances are read again. */
  version?: number;
}) {
  const { t, tag } = useI18n();
  const { library } = useClients();
  const [date, setDate] = useState(() => todayIn(props.zone));
  const [only, setOnly] = useState('');
  const quotaId = props.quota.id;
  // One the quota has stopped covering isn't asked for: the server would refuse it. The quota knows it first, right
  // after an edit; its subjects are read again after that.
  const left =
    only !== '' &&
    (props.quota.per === 'group'
      ? !(props.quota.group_ids ?? []).includes(only)
      : props.subjects && !props.subjects.options.some((option) => option.value === only));
  const asked = left ? '' : only;
  const paged = usePaged<BalanceOut>(
    (cursor, signal) =>
      unwrap(
        library.GET('/v1/quotas/{quota_id}/balances', {
          params: {
            path: { quota_id: quotaId },
            query: {
              date,
              limit: BALANCES_PAGE,
              ...(asked ? { subject: [asked] } : {}),
              ...(cursor ? { cursor } : {}),
            },
          },
          signal,
        }),
      ),
    [library, quotaId, date, asked, props.version],
  );
  const amount = (value: number | null) => (value === null ? t('app.quotas.noValue') : formatAmount(value, tag));
  const allowance = (balance: BalanceOut) =>
    balance.allowance !== null &&
    balance.allowance_full !== null &&
    balance.allowance_full !== undefined &&
    balance.allowance_full !== balance.allowance
      ? t('app.quotas.ofFull', { amount: amount(balance.allowance), full: amount(balance.allowance_full) })
      : amount(balance.allowance);
  const cell = (balance: BalanceOut, key: (typeof NUMBERS)[number]) => {
    if (key === 'allowance') return allowance(balance);
    return amount(key === 'used' ? usedWithoutRequested(balance) : balance[key]);
  };
  const period = (balance: BalanceOut) =>
    balance.period_start && balance.period_end
      ? `${formatDay(balance.period_start, tag)} – ${formatDay(balance.period_end, tag)}`
      : t('app.quotas.allTime');
  const subjects = props.subjects;
  /** A group's name comes with its balance too, for whoever may not look groups up: its id where the host has none. */
  const nameOf = ({ subject, subject_name: brought }: BalanceOut, from: Subjects) =>
    brought && brought !== subject && !from.found(subject) ? brought : from.name(subject);

  return (
    <>
      <Filters>
        <DayField
          name="on"
          label={t('app.quotas.on')}
          value={date}
          required
          onChange={(value) => {
            if (value) setDate(value);
          }}
        />
        {(subjects?.per === 'resource' || subjects?.per === 'group') && subjects.options.length > 0 && (
          <SelectField
            name="only"
            label={t('app.quotas.only')}
            options={[{ value: '', label: t('app.quotas.everyone') }, ...subjects.options]}
            value={asked}
            onChange={setOnly}
          />
        )}
      </Filters>
      <Loaded loading={(paged.loading && !paged.items) || !subjects} problem={paged.problem} reload={paged.reload}>
        {subjects && paged.items?.length === 0 && <Empty title={t('app.quotas.noBalances')} />}
        {subjects && paged.items && paged.items.length > 0 && (
          <Listing
            label={t('app.quotas.balances')}
            columns={[
              t('app.quotas.subject'),
              t('app.quotas.period'),
              ...NUMBERS.map((key) => ({ label: t(`app.quotas.balance.${key}`), number: true })),
              t('app.quotas.balance.expiring'),
            ]}
          >
            {paged.items.map((balance) => (
              <ListRow key={balance.subject}>
                <ListCell
                  label={t('app.quotas.subject')}
                  rowHeader
                  {...(subjects.found(balance.subject) ? {} : { title: balance.subject })}
                >
                  {nameOf(balance, subjects)}
                </ListCell>
                <ListCell label={t('app.quotas.period')}>{period(balance)}</ListCell>
                {NUMBERS.map((key) => (
                  <ListCell key={key} label={t(`app.quotas.balance.${key}`)} number>
                    {cell(balance, key)}
                  </ListCell>
                ))}
                <ListCell label={t('app.quotas.balance.expiring')}>
                  {balance.expiring
                    .map((item) =>
                      t('app.quotas.expiringOn', {
                        amount: formatAmount(item.amount, tag),
                        date: formatDay(item.on, tag),
                      }),
                    )
                    .join(', ')}
                </ListCell>
              </ListRow>
            ))}
          </Listing>
        )}
        <ShowMore more={paged.more} loading={paged.loading} onMore={paged.showMore} />
      </Loaded>
    </>
  );
}
