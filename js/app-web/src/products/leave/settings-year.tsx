/**
 * The leave year in Leave's Settings (M10 spec §5.3): its first month, how many days a week full-time work is, and what
 * carries over. What the form doesn't show of a stored setting (how it's pro-rated, an expiry in days) is sent back as
 * it is.
 */
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { useState } from 'react';
import { formProblem } from '../../admin/refusal';
import { unwrap } from '../../api/problems';
import type { QuotaOut, QuotaPatch } from '../../api/types';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { CheckboxField, Field, SelectField } from '../../ui/field';
import { Form } from '../../ui/form';
import { useAsk } from '../parts/ask';
import { Section, useStatus } from '../parts/section';
import { useStored } from '../use-stored';
import type { LeaveData } from './data';
import { daysTyped } from './settings-allowances';

const MONTHS = /^P(\d+)M$/;
type Expiry = 'never' | 'months' | 'saved';

const expiryOf = (stored: string | null): Expiry =>
  stored === null ? 'never' : MONTHS.test(stored) ? 'months' : 'saved';

/** What the form changes in `quota`; throws its problems. */
export function yearChanges(data: FormData, quota: QuotaOut): QuotaPatch {
  const problems: { path: string[]; code: string }[] = [];
  const changes: QuotaPatch = {};
  const month = Number(data.get('month'));
  if (month !== quota.year_start_month) changes.year_start_month = month;
  if (quota.pro_rate) {
    const days = Number(data.get('part_time_days'));
    if (!Number.isInteger(days) || days < 1 || days > 7) {
      problems.push({ path: ['part_time_days'], code: 'app.quotas.partTimeInvalid' });
    } else if (days !== quota.pro_rate.part_time_days) {
      changes.pro_rate = { ...quota.pro_rate, part_time_days: days };
    }
  }
  const stored = quota.carry_over ?? null;
  if (data.get('carry_over') === 'on') {
    const most = String(data.get('carry_max') ?? '').trim();
    const max = most === '' ? null : daysTyped(most);
    if (most !== '' && max === null) problems.push({ path: ['carry_max'], code: 'app.leave.settings.amountInvalid' });
    let expires = stored?.expires_after ?? null;
    if (data.get('expires') === 'never') expires = null;
    if (data.get('expires') === 'months') {
      const months = Number(data.get('expires_months'));
      if (!Number.isInteger(months) || months < 1) {
        problems.push({ path: ['expires_months'], code: 'app.quotas.expiryInvalid' });
      } else expires = `P${months}M`;
    }
    if (!stored || max !== (stored.max ?? null) || expires !== (stored.expires_after ?? null)) {
      changes.carry_over = { max, expires_after: expires };
    }
  } else if (stored) changes.carry_over = null;
  if (problems.length > 0) throw formProblem(problems);
  return changes;
}

export function LeaveYearSection(props: { data: LeaveData; reload(): void }) {
  const { t } = useI18n();
  const { library } = useClients();
  const [quotas, store] = useStored(props.data.quotas);
  const status = useStatus();
  const [ask, question] = useAsk();

  const save = async (quota: QuotaOut, form: FormData) => {
    status.say(null);
    const changes = yearChanges(form, quota);
    if (Object.keys(changes).length === 0) {
      status.say(t('app.admin.unchanged'));
      return;
    }
    if (changes.year_start_month !== undefined) {
      const yes = await ask({
        title: t('app.leave.settings.monthTitle'),
        text: t('app.leave.settings.monthQuestion'),
        confirm: t('app.leave.settings.monthConfirm'),
      });
      if (!yes) return;
    }
    const changed = await unwrap(
      library.PATCH('/v1/quotas/{quota_id}', { params: { path: { quota_id: quota.id } }, body: changes }),
    );
    store((stored) => stored.map((item) => (item.id === changed.id ? changed : item)));
    status.say(t('app.admin.saved'), true);
    props.reload();
  };

  return (
    <Section title={t('app.leave.settings.year')} status={status}>
      {quotas.map((quota) => (
        <Box key={quota.id} sx={{ '& + &': { mt: 3 } }}>
          {quotas.length > 1 && (
            <Typography variant="h3" sx={{ mb: 1.5 }}>
              {quota.name}
            </Typography>
          )}
          <YearForm
            key={JSON.stringify([quota.year_start_month, quota.pro_rate, quota.carry_over])}
            quota={quota}
            onSave={(form) => save(quota, form)}
          />
        </Box>
      ))}
      {question}
    </Section>
  );
}

function YearForm(props: { quota: QuotaOut; onSave(form: FormData): Promise<void> }) {
  const { t, tag } = useI18n();
  const { quota } = props;
  const stored = quota.carry_over?.expires_after ?? null;
  const [carries, setCarries] = useState(Boolean(quota.carry_over));
  const [expires, setExpires] = useState<Expiry>(expiryOf(stored));
  const month = new Intl.DateTimeFormat(tag, { month: 'long', timeZone: 'UTC' });
  const choices: Expiry[] = expiryOf(stored) === 'saved' ? ['never', 'months', 'saved'] : ['never', 'months'];
  return (
    <Form label={quota.name} submit={t('app.save')} onSubmit={props.onSave}>
      <SelectField
        name="month"
        label={t('app.leave.settings.firstMonth')}
        options={Array.from({ length: 12 }, (_, index) => ({
          value: String(index + 1),
          label: month.format(new Date(Date.UTC(2027, index, 1))),
        }))}
        defaultValue={String(quota.year_start_month)}
      />
      {quota.pro_rate && (
        <Field
          name="part_time_days"
          label={t('app.leave.settings.fullTimeDays')}
          hint={t('app.leave.settings.fullTimeHint')}
          type="number"
          min={1}
          max={7}
          required
          defaultValue={quota.pro_rate.part_time_days ?? ''}
        />
      )}
      <CheckboxField
        name="carry_over"
        label={t('app.leave.settings.carryOver')}
        defaultChecked={carries}
        onChange={setCarries}
      />
      {carries && (
        <>
          <Field
            name="carry_max"
            label={t('app.leave.settings.carryMax')}
            hint={t('app.leave.settings.carryMaxHint')}
            type="number"
            min={0}
            step="any"
            defaultValue={quota.carry_over?.max ?? ''}
          />
          <SelectField
            name="expires"
            label={t('app.leave.settings.expires')}
            options={choices.map((value) => ({
              value,
              label: t(`app.leave.settings.expires.${value}`, { value: stored ?? '' }),
            }))}
            value={expires}
            onChange={(value) => setExpires(value as Expiry)}
          />
          {expires === 'months' && (
            <Field
              name="expires_months"
              label={t('app.leave.settings.months')}
              type="number"
              min={1}
              required
              defaultValue={MONTHS.exec(stored ?? '')?.[1] ?? ''}
            />
          )}
        </>
      )}
    </Form>
  );
}
