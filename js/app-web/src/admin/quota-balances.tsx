/**
 * A quota's balances (part H2 plan, decision 7): one row per subject for the period that contains a date, today in the
 * workspace's zone unless the admin picks another, 200 a page with "Show more"; each row's allowance, granted,
 * deducted, used, requested and remaining in the UI's locale, and what expires when. Whose each row is comes from
 * `Subjects` (decision 8); one not found keeps its id in the row's title.
 */
import { useId, useState } from 'react';
import { unwrap } from '../api/problems';
import type { BalanceOut, QuotaOut } from '../api/types';
import { usePaged } from '../api/use-paged';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { Loaded, ShowMore } from '../ui/loaded';
import { formatAmount, formatDay } from './numbers';
import type { Subjects } from './quota-subjects';
import { todayIn } from './zoned';

const BALANCES_PAGE = 200;
const NUMBERS = ['allowance', 'granted', 'deducted', 'used', 'requested', 'remaining'] as const;

export function Balances(props: {
  quota: QuotaOut;
  zone: string;
  subjects: Subjects | null;
  /** Changes when a grant or an allowance changed: the balances are read again. */
  version?: number;
}) {
  const { t, tag } = useI18n();
  const { library } = useClients();
  const id = useId();
  const [date, setDate] = useState(() => todayIn(props.zone));
  const quotaId = props.quota.id;
  const paged = usePaged<BalanceOut>(
    (cursor, signal) =>
      unwrap(
        library.GET('/v1/quotas/{quota_id}/balances', {
          params: {
            path: { quota_id: quotaId },
            query: { date, limit: BALANCES_PAGE, ...(cursor ? { cursor } : {}) },
          },
          signal,
        }),
      ),
    [library, quotaId, date, props.version],
  );
  const amount = (value: number | null) => (value === null ? t('app.quotas.noValue') : formatAmount(value, tag));
  const period = (balance: BalanceOut) =>
    balance.period_start && balance.period_end
      ? `${formatDay(balance.period_start, tag)} – ${formatDay(balance.period_end, tag)}`
      : t('app.quotas.allTime');
  const subjects = props.subjects;

  return (
    <>
      <p className="field">
        <label htmlFor={`${id}-date`}>{t('app.quotas.on')}</label>
        <input
          id={`${id}-date`}
          type="date"
          value={date}
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (value) setDate(value);
          }}
        />
      </p>
      <Loaded loading={(paged.loading && !paged.items) || !subjects} problem={paged.problem} reload={paged.reload}>
        {subjects && paged.items && paged.items.length === 0 && (
          <p className="admin-empty">{t('app.quotas.noBalances')}</p>
        )}
        {subjects && paged.items && paged.items.length > 0 && (
          <div className="admin-list wide">
            <table>
              <caption className="visually-hidden">{t('app.quotas.balances')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('app.quotas.subject')}</th>
                  <th scope="col">{t('app.quotas.period')}</th>
                  {NUMBERS.map((key) => (
                    <th key={key} scope="col" className="number">
                      {t(`app.quotas.balance.${key}`)}
                    </th>
                  ))}
                  <th scope="col">{t('app.quotas.balance.expiring')}</th>
                </tr>
              </thead>
              <tbody>
                {paged.items.map((balance) => (
                  <tr key={balance.subject}>
                    <th scope="row" title={subjects.found(balance.subject) ? undefined : balance.subject}>
                      {subjects.name(balance.subject)}
                    </th>
                    <td data-label={t('app.quotas.period')}>{period(balance)}</td>
                    {NUMBERS.map((key) => (
                      <td key={key} data-label={t(`app.quotas.balance.${key}`)} className="number">
                        {amount(balance[key])}
                      </td>
                    ))}
                    <td data-label={t('app.quotas.balance.expiring')}>
                      {balance.expiring
                        .map((item) =>
                          t('app.quotas.expiringOn', {
                            amount: formatAmount(item.amount, tag),
                            date: formatDay(item.on, tag),
                          }),
                        )
                        .join(', ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <ShowMore more={paged.more} loading={paged.loading} onMore={paged.showMore} />
      </Loaded>
    </>
  );
}
