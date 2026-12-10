/**
 * A booking type's "Budget" (M8 spec §7.3; part F plan decision 16): hours a project may use, kept as a quota of the
 * workspace on this type alone, counted by share of working hours with no period and warning when it's exceeded. The
 * oldest such quota is the budget; its own page holds everything else about it.
 */
import { type FormEvent, useId, useState } from 'react';
import { Link } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { BookingTypeOut, QuotaIn, QuotaOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { ConfirmButton } from '../ui/confirm-button';
import { readQuotas } from './quotas';

/** Whether a quota is the shape of a budget for `typeId`. */
export function isBudget(quota: QuotaOut, typeId: string): boolean {
  return (
    quota.booking_type_ids.length === 1 &&
    quota.booking_type_ids[0] === typeId &&
    quota.per === 'workspace' &&
    quota.unit === 'working_hours' &&
    quota.weight === 'share' &&
    quota.period === 'none'
  );
}

/** The budgets of `typeId`, oldest first. */
export function budgetsOf(quotas: readonly QuotaOut[], typeId: string): QuotaOut[] {
  return quotas
    .filter((quota) => isBudget(quota, typeId))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
}

/** A new budget's quota: its name cut to the quota's 200 characters. */
export function budgetBody(type: BookingTypeOut, name: string, hours: number): QuotaIn {
  return {
    workspace_id: type.workspace_id,
    name: name.slice(0, 200),
    booking_type_ids: [type.id],
    unit: 'working_hours',
    per: 'workspace',
    period: 'none',
    weight: 'share',
    allowance: hours,
    on_exceed: 'warn',
  };
}

const hoursFormat = (locale: string) => new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });

export function BudgetSection(props: { type: BookingTypeOut; base: string; disabled: boolean }) {
  const { t, translator } = useI18n();
  const { library } = useClients();
  const { type, base, disabled } = props;
  const headingId = useId();
  const hoursId = useId();
  const quotas = useApi((signal) => readQuotas(library, signal, type.workspace_id), [library, type.workspace_id]);
  const found = budgetsOf(quotas.data?.items ?? [], type.id);
  const quota = found[0];
  const balance = useApi(
    async (signal) =>
      quota
        ? (
            await unwrap(
              library.GET('/v1/quotas/{quota_id}/balances', { params: { path: { quota_id: quota.id } }, signal }),
            )
          ).items[0]
        : undefined,
    [library, quota?.id, quota?.allowance],
  );
  const [typed, setTyped] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const hours = typed ?? (quota?.allowance === null || quota?.allowance === undefined ? '' : String(quota.allowance));
  const value = Number(hours);
  const valid = hours.trim() !== '' && Number.isFinite(value) && value >= 0;

  const act = async (work: () => Promise<unknown>) => {
    setRefusal(null);
    setBusy(true);
    try {
      await work();
      setTyped(null);
      quotas.reload();
    } catch (error) {
      const problem = problemOf(error);
      if (!problem.handled) setRefusal(translator.formatProblem(problem.problem));
    } finally {
      setBusy(false);
    }
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!valid) return;
    void act(() =>
      quota
        ? unwrap(
            library.PATCH('/v1/quotas/{quota_id}', {
              params: { path: { quota_id: quota.id } },
              body: { allowance: value },
            }),
          )
        : unwrap(
            library.POST('/v1/quotas', {
              body: budgetBody(type, t('app.budget.name', { type: type.name }), value),
            }),
          ),
    );
  };

  const remove = () => {
    if (!quota) return;
    void act(() => unwrap(library.DELETE('/v1/quotas/{quota_id}', { params: { path: { quota_id: quota.id } } })));
  };

  const number = hoursFormat(translator.locale);
  const used = balance.data ? balance.data.used + balance.data.requested : null;
  return (
    <section className="admin-section budget" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('app.budget.title')}</h2>
      <p className="field-hint">{t('app.budget.hint')}</p>
      {quotas.problem && <p className="field-error">{translator.formatProblem(quotas.problem)}</p>}
      {found.length > 1 && (
        <p className="notice">
          {t('app.budget.several')} <Link to={`${base}/quotas`}>{t('app.budget.quotas')}</Link>
        </p>
      )}
      <form onSubmit={save} className="budget-form">
        <div className="field">
          <label htmlFor={hoursId}>{t('app.budget.hours')}</label>
          <input
            id={hoursId}
            name="budget_hours"
            type="number"
            min="0"
            step="any"
            value={hours}
            onChange={(event) => setTyped(event.currentTarget.value)}
            disabled={disabled || busy || quotas.loading}
          />
        </div>
        <div className="form-actions">
          <button type="submit" className="button primary" disabled={disabled || busy || !valid}>
            {t('app.budget.save')}
          </button>
          {quota && (
            <ConfirmButton
              label={t('app.budget.remove')}
              confirm={t('app.budget.removeConfirm')}
              disabled={disabled || busy}
              onConfirm={remove}
            />
          )}
        </div>
      </form>
      {refusal && (
        <p className="field-error" role="alert">
          {refusal}
        </p>
      )}
      {quota && used !== null && balance.data && (
        <p>
          {t('app.budget.use', {
            used: number.format(used),
            total: number.format(used + balance.data.remaining),
            left: number.format(balance.data.remaining),
          })}
        </p>
      )}
      {quota && (
        <p>
          <Link to={`${base}/quotas/${quota.id}`}>{t('app.budget.open')}</Link>
        </p>
      )}
    </section>
  );
}
