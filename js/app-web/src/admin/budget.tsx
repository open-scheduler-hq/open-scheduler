/**
 * A booking type's "Budget" (M8 spec §7.3), in a dialog over the types: hours a project may use, kept as a quota of the
 * workspace on this type alone, counted by share of working hours with no period and warning when it's exceeded. The
 * oldest such quota is the budget; its own page holds everything else about it. The form waits for the quotas (a failed
 * read would make a second budget), and a budget gone over says by how much. Deleting the type deletes its budgets too
 * (`deleteBudgets`).
 */
import Typography from '@mui/material/Typography';
import type { ApiClient, Problem } from '@open-scheduler/core';
import { useState } from 'react';
import { Link } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { BookingTypeOut, QuotaIn, QuotaOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { PartActions } from '../ui/actions';
import { ConfirmButton } from '../ui/confirm-button';
import { Field } from '../ui/field';
import { useFormState } from '../ui/form';
import { FormDialog, useDialogDone } from '../ui/form-dialog';
import { Notice } from '../ui/notice';
import { together } from './over-list';
import { readQuotas } from './quotas';
import { formProblem } from './refusal';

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

/** Takes the budget away, and closes the dialog. */
function RemoveBudget(props: { quota: QuotaOut; onRemoved(): void }) {
  const { t, translator } = useI18n();
  const { library } = useClients();
  const { busy } = useFormState();
  const close = useDialogDone();
  const [refusal, setRefusal] = useState<Problem | null>(null);

  const remove = async () => {
    setRefusal(null);
    try {
      await unwrap(library.DELETE('/v1/quotas/{quota_id}', { params: { path: { quota_id: props.quota.id } } }));
    } catch (error) {
      const found = problemOf(error);
      if (found.handled) return;
      if (found.problem.status !== 404) return setRefusal(found.problem);
    }
    props.onRemoved();
    close();
  };

  return (
    <>
      <PartActions>
        <ConfirmButton
          label={t('app.budget.remove')}
          confirm={t('app.budget.removeConfirm')}
          disabled={busy}
          onConfirm={() => void remove()}
        />
      </PartActions>
      {refusal && <Notice kind="error">{translator.formatProblem(refusal)}</Notice>}
    </>
  );
}

export function BudgetDialog(props: {
  type: BookingTypeOut;
  base: string;
  /** What was done, in words. */
  onDone(said: string): void;
  onClose(): void;
}) {
  const { t, translator } = useI18n();
  const { library } = useClients();
  const { type, base } = props;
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
    [library, quota?.id],
  );

  const save = async (data: FormData) => {
    const typed = String(data.get('budget_hours') ?? '').trim();
    const hours = Number(typed);
    if (typed === '' || !Number.isFinite(hours) || hours < 0) {
      throw formProblem([{ path: ['budget_hours'], code: 'app.budget.hoursRequired' }]);
    }
    if (hours === quota?.allowance) return props.onDone(t('app.admin.unchanged'));
    if (quota) {
      await unwrap(
        library.PATCH('/v1/quotas/{quota_id}', {
          params: { path: { quota_id: quota.id } },
          body: { allowance: hours },
        }),
      );
    } else {
      const name = t('app.budget.name', { type: type.name });
      await unwrap(library.POST('/v1/quotas', { body: budgetBody(type, name, hours) }));
    }
    props.onDone(t('app.budget.saved', { type: type.name }));
  };

  const number = hoursFormat(translator.locale);
  const used = balance.data ? balance.data.used : null; // `used` holds `requested`, what still waits
  return (
    <FormDialog
      title={t('app.budget.of', { type: type.name })}
      submit={t('app.budget.save')}
      reading={together(quotas)}
      onSubmit={save}
      onClose={props.onClose}
    >
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        {t('app.budget.hint')}
      </Typography>
      {found.length > 1 && (
        <Notice kind="info">
          {t('app.budget.several')} <Link to={`${base}/quotas`}>{t('app.budget.quotas')}</Link>
        </Notice>
      )}
      <Field
        name="budget_hours"
        label={t('app.budget.hours')}
        type="number"
        min="0"
        step="any"
        required
        defaultValue={quota?.allowance ?? ''}
      />
      {quota && (
        <>
          <p>
            {used !== null && balance.data && (
              <>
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
                    })}{' '}
              </>
            )}
            <Link to={`${base}/quotas/${quota.id}`}>{t('app.budget.open')}</Link>
          </p>
          <RemoveBudget quota={quota} onRemoved={() => props.onDone(t('app.budget.removed', { type: type.name }))} />
        </>
      )}
    </FormDialog>
  );
}
