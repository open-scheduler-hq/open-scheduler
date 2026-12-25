/**
 * A booking type's "Budget" (M8 spec §7.3): hours a project may use, kept as a quota of the
 * workspace on this type alone, counted by share of working hours with no period and warning when it's exceeded. The
 * oldest such quota is the budget; its own page holds everything else about it. Save waits for the quotas' read (a
 * failed read would make a second budget), and a budget gone over says by how much. Deleting the type deletes its
 * budgets too (`deleteBudgets`).
 */
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { ApiClient, Problem } from '@open-scheduler/core';
import { type FormEvent, useState } from 'react';
import { Link } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { BookingTypeOut, QuotaIn, QuotaOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { Actions } from '../ui/actions';
import { ConfirmButton } from '../ui/confirm-button';
import { Field } from '../ui/field';
import { Notice } from '../ui/notice';
import { Part } from './part';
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

/**
 * Deletes the budgets of `typeId` (a type just deleted: they'd count nothing); whether all went, a gone one included.
 */
export async function deleteBudgets(library: ApiClient, workspaceId: string, typeId: string): Promise<boolean> {
  try {
    const quotas = await readQuotas(library, new AbortController().signal, workspaceId);
    for (const quota of budgetsOf(quotas.items, typeId)) {
      try {
        await unwrap(library.DELETE('/v1/quotas/{quota_id}', { params: { path: { quota_id: quota.id } } }));
      } catch (error) {
        if (problemOf(error).problem.status !== 404) throw error;
      }
    }
    return true;
  } catch {
    return false;
  }
}

const hoursFormat = (locale: string) => new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });

/** What the section says and its form, under each other, as wide as a form. */
const Lines = styled('div')({ display: 'grid', gap: 12, maxWidth: '28rem', '& > p': { margin: 0 } });

const BudgetForm = styled('form')({ display: 'grid', gap: 14 });

export function BudgetSection(props: { type: BookingTypeOut; base: string; disabled: boolean }) {
  const { t, translator } = useI18n();
  const { library } = useClients();
  const { type, base, disabled } = props;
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
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const hours = typed ?? (quota?.allowance === null || quota?.allowance === undefined ? '' : String(quota.allowance));
  const value = Number(hours);
  const valid = hours.trim() !== '' && Number.isFinite(value) && value >= 0;
  // Unread quotas (loading, or a failed read) may hold the budget: a save then would make a second one.
  const unread = quotas.loading || quotas.problem !== null;

  const act = async (work: () => Promise<unknown>) => {
    setRefusal(null);
    setBusy(true);
    try {
      await work();
      setTyped(null);
      quotas.reload();
    } catch (error) {
      const problem = problemOf(error);
      if (!problem.handled) setRefusal(problem.problem);
    } finally {
      setBusy(false);
    }
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!valid || unread) return;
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
  const used = balance.data ? balance.data.used : null; // `used` holds `requested`, what still waits
  return (
    <Part title={t('app.budget.title')}>
      <Lines>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {t('app.budget.hint')}
        </Typography>
        {quotas.problem && <Notice kind="error">{translator.formatProblem(quotas.problem)}</Notice>}
        {found.length > 1 && (
          <Notice kind="info">
            {t('app.budget.several')} <Link to={`${base}/quotas`}>{t('app.budget.quotas')}</Link>
          </Notice>
        )}
        <BudgetForm onSubmit={save}>
          <Field
            name="budget_hours"
            label={t('app.budget.hours')}
            type="number"
            min="0"
            step="any"
            value={hours}
            onChange={(event) => setTyped(event.currentTarget.value)}
            disabled={disabled || busy || quotas.loading}
          />
          <Actions>
            <Button
              type="submit"
              variant="contained"
              color="primary"
              loading={busy}
              disabled={disabled || !valid || unread}
            >
              {t('app.budget.save')}
            </Button>
            {quota && (
              <ConfirmButton
                label={t('app.budget.remove')}
                confirm={t('app.budget.removeConfirm')}
                disabled={disabled || busy}
                onConfirm={remove}
              />
            )}
          </Actions>
        </BudgetForm>
        {refusal && <Notice kind="error">{translator.formatProblem(refusal)}</Notice>}
        {quota && used !== null && balance.data && (
          <p>
            {balance.data.remaining < 0
              ? t('app.budget.over', {
                  used: number.format(used),
                  total: number.format(used + balance.data.remaining),
                  over: number.format(-balance.data.remaining),
                })
              : t('app.budget.use', {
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
      </Lines>
    </Part>
  );
}
