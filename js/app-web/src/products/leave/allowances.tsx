/**
 * A person's leave allowances on their page in People (M10 spec §5.2, §5.3): this leave year's and where it's from, and
 * the next one's when it differs. HR sets the person's own, goes back to the location's, and adjusts a leave year by
 * days, each with a reason; the person reads theirs. When the location's allowance changed, it applies from the next
 * leave year, and HR may give the difference now: an adjustment marked with the year and the new allowance, so each
 * change is suggested once, and a later one only by what it adds.
 */
import type { Schemas } from '@open-scheduler/core';
import { type ReactNode, useState } from 'react';
import { formatAmount, formatDay } from '../../admin/numbers';
import { formProblem } from '../../admin/refusal';
import { unwrap } from '../../api/problems';
import type { Person } from '../../api/types';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { useWorkspaceToday } from '../../pages/workspace-today';
import { readAll } from '../../reads/pages';
import { useClients, useSignedIn } from '../../session/session';
import { ConfirmButton } from '../../ui/confirm-button';
import { Field, SelectField } from '../../ui/field';
import { Form } from '../../ui/form';
import { Loaded } from '../../ui/loaded';
import { Section, useStatus } from '../parts/section';
import { useShell } from '../shell-data';
import { type LeaveData, useLeave } from './data';
import { leaveYear } from './dates';
import { daysTyped, MOST_DAYS } from './settings-allowances';
import { LeaveWords } from './words';

type Grant = Schemas['QuotaGrantOut'];

/** The mark of an adjustment that gave a location's change early: `<the leave year's first day>:<the allowance>`. */
const DIFFERENCE = 'products.leave.difference';

/** Nothing where Leave isn't added, for former staff, and for anyone but HR and the person themself. */
export function LeaveAllowances(props: { person: Person; location: string | null }) {
  const { session } = useSignedIn();
  const leave = useShell()?.shown.find((item) => item.product.id === 'products.leave');
  const hr = leave?.pages.some((page) => page.id === 'settings') ?? false;
  const own = props.person.user_id !== null && props.person.user_id === session.user.id;
  if (!leave || props.person.former || !(hr || own)) return null;
  return (
    <LeaveWords>
      <Allowances {...props} workspace={leave.workspace} hr={hr} />
    </LeaveWords>
  );
}

type Allowance = NonNullable<ReturnType<typeof useAllowances>['data']>[number];

function useAllowances(person: string) {
  const { products } = useClients();
  return useApi(
    async (signal) =>
      (
        await unwrap(
          products.GET('/v1/plugins/products/leave/people/{person_id}/allowances', {
            params: { path: { person_id: person } },
            signal,
          }),
        )
      ).items,
    [products, person],
  );
}

function Allowances(props: { person: Person; location: string | null; workspace: string; hr: boolean }) {
  const { t } = useI18n();
  const status = useStatus();
  const leave = useLeave(props.workspace);
  const read = useAllowances(props.person.id);
  return (
    <Section title={t('app.leave.allowances.title')} status={status}>
      <Loaded
        loading={(read.loading && !read.data) || (leave.loading && !leave.data)}
        problem={read.problem ?? leave.problem}
        reload={() => {
          read.reload();
          leave.reload();
        }}
      >
        {leave.data &&
          read.data?.map((allowance) => (
            <OneAllowance
              key={allowance.quota_id}
              {...props}
              allowance={allowance}
              data={leave.data as LeaveData}
              status={status}
              reload={read.reload}
            />
          ))}
      </Loaded>
    </Section>
  );
}

function OneAllowance(props: {
  person: Person;
  location: string | null;
  hr: boolean;
  allowance: Allowance;
  data: LeaveData;
  status: ReturnType<typeof useStatus>;
  reload(): void;
}) {
  const { t, tag } = useI18n();
  const { products, library } = useClients();
  const { person, allowance, status, hr } = props;
  const location = props.location ?? t('app.leave.allowances.theLocation');
  const quotaId = allowance.quota_id;
  const quota = props.data.quotas.find((item) => item.id === quotaId);
  const today = useWorkspaceToday(props.data.zone);
  const [open, setOpen] = useState<'set' | 'add' | 'give' | null>(null);
  const grants = useApi(
    async (signal) =>
      hr
        ? await readAll((cursor) =>
            unwrap(
              library.GET('/v1/quotas/{quota_id}/grants', {
                params: { path: { quota_id: quotaId }, query: { subject: person.id, ...(cursor ? { cursor } : {}) } },
                signal,
              }),
            ),
          )
        : [],
    [library, hr, quotaId, person.id],
  );
  if (!today) return null;
  const amount = (value: number) => formatAmount(value, tag);
  const years = [0, 1].map((offset) => leaveYear(today, quota?.year_start_month ?? 1, offset));
  const thisYear = years[0] as { first: string; last: string };
  const yearOptions = years.map((year, index) => ({
    value: String(index),
    label: t(`app.leave.allowances.${index === 0 ? 'thisYear' : 'nextYear'}`, {
      first: formatDay(year.first, tag),
      last: formatDay(year.last, tag),
    }),
  }));
  const chosen = (form: FormData, name: string) => years[Number(form.get(name))] ?? thisYear;
  const path = { person_id: person.id, quota_id: quotaId };

  const start = (next: typeof open) => {
    status.say(null);
    setOpen(next);
  };
  const done = () => {
    setOpen(null);
    status.say(t('app.admin.saved'), true);
    props.reload();
    grants.reload();
  };
  const attempt = async (run: () => Promise<unknown>) => {
    status.say(null);
    try {
      await run();
    } catch (error) {
      status.refuse(error);
      return;
    }
    done();
  };

  const set = async (form: FormData) => {
    const days = daysTyped(form.get('amount'));
    if (days === null) throw formProblem([{ path: ['amount'], code: 'app.leave.settings.amountInvalid' }]);
    await unwrap(
      products.PUT('/v1/plugins/products/leave/people/{person_id}/allowances/{quota_id}', {
        params: { path },
        body: { amount: days, valid_from: chosen(form, 'year').first },
      }),
    );
    done();
  };

  const mark = `${thisYear.first}:${allowance.default}`;
  const add = async (form: FormData) => {
    const typed = String(form.get('amount') ?? '').trim();
    const days = Number(typed);
    const note = String(form.get('note') ?? '').trim();
    const problems = [
      ...(typed === '' || !Number.isFinite(days) || days === 0 || Math.abs(days) > MOST_DAYS
        ? [{ path: ['amount'], code: 'app.leave.allowances.daysInvalid' }]
        : []),
      ...(note === '' ? [{ path: ['note'], code: 'app.leave.allowances.reasonMissing' }] : []),
    ];
    if (problems.length > 0) throw formProblem(problems);
    const year = open === 'give' ? thisYear : chosen(form, 'year');
    await unwrap(
      library.POST('/v1/quotas/{quota_id}/grants', {
        params: { path: { quota_id: quotaId } },
        body: {
          subject: person.id,
          amount: days,
          note,
          valid_from: year.first,
          valid_until: year.last,
          ...(open === 'give' ? { metadata: { [DIFFERENCE]: mark } } : {}),
        },
      }),
    );
    done();
  };

  // What the location's allowance was when the difference was last given this year: only a change since then is offered,
  // however many days HR gave (fewer to somebody who works part-time).
  const given = [...(grants.data ?? [])]
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
    .map((grant) => String(grant.metadata?.[DIFFERENCE] ?? '').split(`${thisYear.first}:`))
    .find((parts) => parts.length === 2 && parts[0] === '')?.[1];
  const base = given === undefined ? allowance.current : Number(given);
  // Without a `difference`, the location's default isn't what this person has, or won't be.
  const difference =
    grants.data && allowance.difference !== null && allowance.default !== null && base !== null
      ? Number((allowance.default - base).toFixed(4))
      : 0;
  const cancel = (
    <button type="button" className="button" onClick={() => start(null)}>
      {t('app.cancel')}
    </button>
  );
  const button = (what: 'set' | 'add' | 'give', label: string): ReactNode => (
    <button type="button" className="button" onClick={() => start(what)}>
      {label}
    </button>
  );
  const current = () => {
    if (allowance.current === null) return t('app.leave.allowances.none');
    const shown = { amount: amount(allowance.current), location };
    if (allowance.source === 'location') return t('app.leave.allowances.fromLocation', shown);
    return t(`app.leave.allowances.${allowance.source === 'personal' ? 'own' : 'plain'}`, shown);
  };

  return (
    <div className="leave-allowance">
      <h3>{allowance.quota_name}</h3>
      <p>{current()}</p>
      {allowance.next !== null && allowance.next_from && (
        <p>
          {t('app.leave.allowances.next', {
            amount: amount(allowance.next),
            day: formatDay(allowance.next_from, tag),
          })}
        </p>
      )}
      <p className="field-hint">{t('app.leave.allowances.fullTime')}</p>
      {hr && (
        <>
          {open === 'set' ? (
            <Form label={t('app.leave.allowances.set')} submit={t('app.save')} actions={cancel} onSubmit={set}>
              <Field
                name="amount"
                label={t('app.leave.allowances.amount')}
                type="number"
                min={0}
                max={MOST_DAYS}
                step="any"
                required
                defaultValue={allowance.current ?? allowance.default ?? ''}
              />
              <SelectField name="year" label={t('app.leave.allowances.from')} options={yearOptions} />
            </Form>
          ) : (
            <div className="row-actions">
              {button('set', t('app.leave.allowances.set'))}
              {(allowance.next_source ?? allowance.source) === 'personal' && (
                <ConfirmButton
                  label={t('app.leave.allowances.back')}
                  confirm={t('app.leave.allowances.backConfirm')}
                  question={t('app.leave.allowances.backQuestion')}
                  onConfirm={() =>
                    void attempt(() =>
                      unwrap(
                        products.DELETE('/v1/plugins/products/leave/people/{person_id}/allowances/{quota_id}', {
                          params: { path },
                        }),
                      ),
                    )
                  }
                />
              )}
            </div>
          )}
          {difference !== 0 && open !== 'give' && (
            <div className="notice">
              <p>
                {t('app.leave.allowances.difference', {
                  location,
                  default: amount(allowance.default ?? 0),
                  current: amount(base ?? 0),
                })}
              </p>
              {button('give', t('app.leave.allowances.giveNow'))}
            </div>
          )}
          <h4>{t('app.leave.allowances.adjustments')}</h4>
          <Loaded loading={grants.loading && !grants.data} problem={grants.problem} reload={grants.reload}>
            <Adjustments
              grants={grants.data ?? []}
              onDelete={(grant) =>
                void attempt(() =>
                  unwrap(library.DELETE('/v1/quota-grants/{grant_id}', { params: { path: { grant_id: grant.id } } })),
                )
              }
            />
          </Loaded>
          {open === 'add' || open === 'give' ? (
            <Form
              key={open}
              label={t('app.leave.allowances.add')}
              submit={t('app.leave.allowances.addButton')}
              actions={cancel}
              onSubmit={add}
            >
              {open === 'give' && <p>{t('app.leave.allowances.giveHint')}</p>}
              <Field
                name="amount"
                label={t('app.leave.allowances.days')}
                hint={t('app.leave.allowances.daysHint')}
                type="number"
                step="any"
                required
                defaultValue={open === 'give' ? difference : ''}
              />
              <Field
                name="note"
                label={t('app.leave.allowances.reason')}
                maxLength={2000}
                required
                defaultValue={open === 'give' ? t('app.leave.allowances.giveReason', { location }) : ''}
              />
              {open === 'add' && (
                <SelectField name="year" label={t('app.leave.allowances.year')} options={yearOptions} />
              )}
            </Form>
          ) : (
            <p>{button('add', t('app.leave.allowances.add'))}</p>
          )}
        </>
      )}
    </div>
  );
}

function Adjustments(props: { grants: readonly Grant[]; onDelete(grant: Grant): void }) {
  const { t, tag } = useI18n();
  if (props.grants.length === 0) return <p>{t('app.leave.allowances.noAdjustments')}</p>;
  const signed = new Intl.NumberFormat(tag, { maximumFractionDigits: 4, signDisplay: 'exceptZero' });
  return (
    <ul className="leave-types">
      {[...props.grants]
        .sort((a, b) => b.valid_from.localeCompare(a.valid_from))
        .map((grant) => (
          <li key={grant.id}>
            <p>
              <strong>{signed.format(grant.amount)}</strong>{' '}
              <span>{grant.carried_from ? t('app.leave.allowances.carried') : grant.note}</span>
            </p>
            <p className="field-hint">
              {grant.valid_until
                ? t('app.leave.allowances.valid', {
                    from: formatDay(grant.valid_from, tag),
                    until: formatDay(grant.valid_until, tag),
                  })
                : t('app.leave.allowances.validFrom', { from: formatDay(grant.valid_from, tag) })}
            </p>
            {!grant.carried_from && (
              <ConfirmButton
                label={t('app.delete')}
                confirm={t('app.leave.allowances.deleteConfirm')}
                onConfirm={() => props.onDelete(grant)}
              />
            )}
          </li>
        ))}
    </ul>
  );
}
