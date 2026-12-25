/**
 * A category's limit per person in Equipment's Settings (M10 spec §6.2): a quota of its booking type alone, per person,
 * in hours a week or a month, that refuses a booking past it, named "<category> per person". Emptied, it is deleted
 * after one question. A quota made otherwise in Advanced (in days, of several categories, one that only warns) isn't
 * this limit and is left alone.
 */

import { readQuotas } from '../../admin/quotas';
import { formProblem } from '../../admin/refusal';
import { unwrap } from '../../api/problems';
import type { QuotaOut, QuotaPatch } from '../../api/types';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { Field, SelectField } from '../../ui/field';
import { Form } from '../../ui/form';
import { Loaded } from '../../ui/loaded';
import { useAsk } from '../parts/ask';
import { Section, useStatus } from '../parts/section';
import { useStored } from '../use-stored';
import type { EquipmentCategory } from './data';

const PERIODS = ['week', 'month'] as const;

/** The category's limit per person: hours a week or a month of its booking type alone, per person, that refuses. */
function isLimitOf(bookingType: string) {
  return (quota: QuotaOut) =>
    !quota.prototype &&
    quota.on_exceed === 'reject' &&
    quota.booking_type_ids.length === 1 &&
    quota.booking_type_ids[0] === bookingType &&
    quota.per === 'user' &&
    quota.unit === 'hours' &&
    (quota.period === 'week' || quota.period === 'month');
}

export function PerPersonSection(props: { workspace: string; category: EquipmentCategory }) {
  const { t } = useI18n();
  const { library } = useClients();
  const status = useStatus();
  const [ask, question] = useAsk();
  const { category } = props;
  const quotas = useApi((signal) => readQuotas(library, signal, props.workspace), [library, props.workspace]);
  // What a save answered counts until it is read again: a second save changes the limit just made, never makes another.
  const [stored = [], store] = useStored(quotas.data?.items);
  const found = stored.find(isLimitOf(category.bookingType));

  const save = async (form: FormData) => {
    status.say(null);
    const text = String(form.get('hours') ?? '').trim();
    const period = form.get('period') === 'month' ? 'month' : 'week';
    if (text === '') {
      if (!found) {
        status.say(t('app.admin.unchanged'));
        return;
      }
      const yes = await ask({
        title: t('app.equipment.settings.removeLimitTitle'),
        text: t('app.equipment.settings.removeLimitQuestion', { category: category.name }),
        confirm: t('app.equipment.settings.removeLimit'),
      });
      if (!yes) return;
      await unwrap(library.DELETE('/v1/quotas/{quota_id}', { params: { path: { quota_id: found.id } } }));
      store((before = []) => before.filter((quota) => quota.id !== found.id));
      status.say(t('app.equipment.settings.limitRemoved'), true);
      quotas.reload();
      return;
    }
    const hours = Number(text);
    if (!Number.isFinite(hours) || hours <= 0) {
      throw formProblem([{ path: ['hours'], code: 'app.equipment.settings.perPersonInvalid' }]);
    }
    if (found) {
      const changes: QuotaPatch = {};
      if (hours !== found.allowance) changes.allowance = hours;
      if (period !== found.period) changes.period = period;
      if (Object.keys(changes).length === 0) {
        status.say(t('app.admin.unchanged'));
        return;
      }
      const changed = await unwrap(
        library.PATCH('/v1/quotas/{quota_id}', { params: { path: { quota_id: found.id } }, body: changes }),
      );
      store((before = []) => before.map((quota) => (quota.id === changed.id ? changed : quota)));
    } else {
      const made = await unwrap(
        library.POST('/v1/quotas', {
          body: {
            workspace_id: props.workspace,
            name: t('app.equipment.settings.perPersonName', { category: category.name }),
            booking_type_ids: [category.bookingType],
            unit: 'hours',
            per: 'user',
            period,
            allowance: hours,
            on_exceed: 'reject',
          },
        }),
      );
      store((before = []) => [...before, made]);
    }
    status.say(t('app.admin.saved'), true);
    quotas.reload();
  };

  return (
    <Section title={t('app.equipment.settings.perPerson')} status={status}>
      <Loaded
        loading={quotas.loading && !quotas.data}
        problem={quotas.data ? null : quotas.problem}
        reload={quotas.reload}
      >
        {quotas.data && (
          <Form
            key={JSON.stringify([found?.id, found?.allowance, found?.period])}
            label={t('app.equipment.settings.perPerson')}
            submit={t('app.save')}
            onSubmit={save}
          >
            <Field
              name="hours"
              label={t('app.equipment.settings.perPersonHours')}
              hint={t('app.equipment.settings.perPersonHint')}
              type="number"
              min={0}
              step="any"
              defaultValue={found?.allowance ?? ''}
            />
            <SelectField
              name="period"
              label={t('app.equipment.settings.per')}
              options={PERIODS.map((value) => ({ value, label: t(`app.equipment.settings.per.${value}`) }))}
              defaultValue={found?.period ?? 'week'}
            />
          </Form>
        )}
      </Loaded>
      {question}
    </Section>
  );
}
