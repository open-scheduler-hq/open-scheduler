/**
 * The leave year in Leave's Settings (M10 spec §5.3): its first month and how many days a week full-time work is, one
 * for all allowances (`PUT /leave/year`), and what carries over of each. What the form doesn't show of a stored setting
 * (how it's pro-rated, an expiry in days) stays as it is.
 */
import { formProblem } from '../../admin/refusal';
import { FRAMED } from '../../admin/rows';
import { unwrap } from '../../api/problems';
import type { QuotaOut } from '../../api/types';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { Field, FieldGroup, SelectField } from '../../ui/field';
import { Form } from '../../ui/form';
import { Hint } from '../../ui/hint';
import { useAsk } from '../parts/ask';
import { Section, useStatus } from '../parts/section';
import { useStored } from '../use-stored';
import { type CarryOver, CarryOverFields, carryOverTyped, type Problems, sameCarryOver } from './carry-over';
import type { LeaveData } from './data';

const daysOf = (quota: QuotaOut) => quota.pro_rate?.part_time_days ?? null;

interface YearChanges {
  /** The first month and the days a week, when either changes for an allowance; `month`: whether the month does. */
  year: { year_start_month: number; part_time_days: number | null } | null;
  month: boolean;
  carryOver: { id: string; value: CarryOver | null }[];
}

/** What the form changes in `quotas`; throws its problems. */
function yearChanges(form: FormData, quotas: readonly QuotaOut[]): YearChanges {
  const problems: Problems = [];
  const first = Number(form.get('year_start_month'));
  const month = quotas.some((quota) => quota.year_start_month !== first);
  const rated = quotas.filter((quota) => quota.pro_rate);
  const days = rated.length > 0 ? Number(form.get('part_time_days')) : null;
  if (days !== null && (!Number.isInteger(days) || days < 1 || days > 7)) {
    problems.push({ path: ['part_time_days'], code: 'app.quotas.partTimeInvalid' });
  }
  const carryOver = quotas.flatMap((quota) => {
    const stored = quota.carry_over ?? null;
    const value = carryOverTyped(form, stored, problems, [quota.id]);
    return sameCarryOver(value, stored) ? [] : [{ id: quota.id, value }];
  });
  if (problems.length > 0) throw formProblem(problems);
  const moved = month || rated.some((quota) => daysOf(quota) !== days);
  return { year: moved ? { year_start_month: first, part_time_days: days } : null, month, carryOver };
}

export function LeaveYearSection(props: { data: LeaveData; reload(): void }) {
  const { t } = useI18n();
  const { library, products } = useClients();
  const [quotas, store] = useStored(props.data.quotas);
  const status = useStatus();
  const [ask, question] = useAsk();
  const notes = { forbidden: t('app.leave.settings.carryOffRefused') };

  const save = async (form: FormData) => {
    status.say(null);
    const { year, month, carryOver } = yearChanges(form, quotas);
    if (!year && carryOver.length === 0) {
      status.say(t('app.admin.unchanged'));
      return;
    }
    if (month) {
      const yes = await ask({
        title: t('app.leave.settings.monthTitle'),
        text: t('app.leave.settings.monthQuestion'),
        confirm: t('app.leave.settings.monthConfirm'),
      });
      if (!yes) return;
    }
    const changed = new Map<string, QuotaOut>();
    let refusal: unknown = null;
    try {
      if (year) {
        const answer = await unwrap(products.PUT('/v1/plugins/products/leave/year', { body: year }));
        for (const quota of answer.items) changed.set(quota.id, quota);
      }
      for (const { id, value } of carryOver) {
        const params = { path: { quota_id: id } };
        changed.set(id, await unwrap(library.PATCH('/v1/quotas/{quota_id}', { params, body: { carry_over: value } })));
      }
    } catch (error) {
      // Nothing is stored: the form stays as it was filled in. Else it starts over with what is.
      if (changed.size === 0) throw error;
      refusal = error;
    }
    store((stored) => stored.map((item) => changed.get(item.id) ?? item));
    if (refusal) status.refuse(refusal, notes);
    else status.say(t('app.admin.saved'), true);
    props.reload();
  };

  const settings = quotas.map((quota) => [quota.id, quota.year_start_month, quota.pro_rate, quota.carry_over]);
  return (
    <Section title={t('app.leave.settings.year')} status={status}>
      <YearForm key={JSON.stringify([status.round, settings])} quotas={quotas} notes={notes} onSave={save} />
      {question}
    </Section>
  );
}

function YearForm(props: {
  quotas: readonly QuotaOut[];
  notes: Readonly<Record<string, string>>;
  onSave(form: FormData): Promise<void>;
}) {
  const { t, tag } = useI18n();
  const { quotas } = props;
  const month = new Intl.DateTimeFormat(tag, { month: 'long', timeZone: 'UTC' });
  const rated = quotas.filter((quota) => quota.pro_rate);
  // Advanced can set each allowance's own.
  const differ = new Set(quotas.map((quota) => quota.year_start_month)).size > 1 || new Set(rated.map(daysOf)).size > 1;
  return (
    <Form
      label={t('app.leave.settings.year')}
      submit={t('app.save')}
      onSubmit={props.onSave}
      codeFields={{ 'products.leave_year_carried': 'year_start_month' }}
      notes={props.notes}
    >
      <SelectField
        name="year_start_month"
        label={t('app.leave.settings.firstMonth')}
        options={Array.from({ length: 12 }, (_, index) => ({
          value: String(index + 1),
          label: month.format(new Date(Date.UTC(2027, index, 1))),
        }))}
        defaultValue={String(quotas[0]?.year_start_month ?? 1)}
      />
      {rated[0] && (
        <Field
          name="part_time_days"
          label={t('app.leave.settings.fullTimeDays')}
          hint={t('app.leave.settings.fullTimeHint')}
          type="number"
          min={1}
          max={7}
          required
          defaultValue={daysOf(rated[0]) ?? ''}
        />
      )}
      {differ && <Hint>{t('app.leave.settings.yearDiffers')}</Hint>}
      {quotas.map((quota) =>
        quotas.length > 1 ? (
          <FieldGroup key={quota.id} name={quota.id} legend={quota.name} sx={FRAMED}>
            <CarryOverFields stored={quota.carry_over ?? null} path={[quota.id]} />
          </FieldGroup>
        ) : (
          <CarryOverFields key={quota.id} stored={quota.carry_over ?? null} path={[quota.id]} />
        ),
      )}
    </Form>
  );
}
