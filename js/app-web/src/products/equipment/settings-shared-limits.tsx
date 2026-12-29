/**
 * A category's limits per person and per group in Equipment's Settings (M10 spec §6.2): each a quota of its booking
 * type alone, in hours a week or a month, that refuses a booking past it, named "<category> per person" or "<category>
 * per group"; the one per group names its groups, whose members share the hours. Each is saved by itself, and both hold
 * at once. Emptied, a limit is deleted after one question. A quota made otherwise in Advanced (in days, of several
 * categories, one that only warns) isn't such a limit and is left alone, as is a second one per group: the page says
 * there are more.
 */

import { GroupsField, groupsOf, sameGroups } from '../../admin/groups-field';
import { limitsNobody, readQuotas } from '../../admin/quotas';
import { formProblem } from '../../admin/refusal';
import { unwrap } from '../../api/problems';
import type { QuotaOut, QuotaPatch } from '../../api/types';
import { type ApiState, useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { Field, SelectField } from '../../ui/field';
import { Form } from '../../ui/form';
import { Hint } from '../../ui/hint';
import { Loaded } from '../../ui/loaded';
import { Notice } from '../../ui/notice';
import { useAsk } from '../parts/ask';
import { Section, useStatus } from '../parts/section';
import { useStored } from '../use-stored';
import type { EquipmentCategory } from './data';

const PERIODS = ['week', 'month'] as const;

/** Whose hours a limit counts, and its texts. */
const PERSON = {
  per: 'user',
  title: 'app.equipment.settings.perPerson',
  hours: 'app.equipment.settings.perPersonHours',
  hint: 'app.equipment.settings.perPersonHint',
  name: 'app.equipment.settings.perPersonName',
  remove: 'app.equipment.settings.removeLimitQuestion',
} as const;
const GROUP = {
  per: 'group',
  title: 'app.equipment.settings.perGroup',
  hours: 'app.equipment.settings.perGroupHours',
  hint: 'app.equipment.settings.perGroupHint',
  name: 'app.equipment.settings.perGroupName',
  remove: 'app.equipment.settings.removeGroupLimitQuestion',
} as const;

/** The category's limits of this kind: hours a week or a month of its booking type alone, that refuse. */
function isLimitOf(bookingType: string, per: QuotaOut['per']) {
  return (quota: QuotaOut) =>
    !quota.prototype &&
    quota.on_exceed === 'reject' &&
    quota.booking_type_ids.length === 1 &&
    quota.booking_type_ids[0] === bookingType &&
    quota.per === per &&
    quota.unit === 'hours' &&
    (quota.period === 'week' || quota.period === 'month');
}

export function SharedLimits(props: { workspace: string; category: EquipmentCategory }) {
  const { library } = useClients();
  const quotas = useApi((signal) => readQuotas(library, signal, props.workspace), [library, props.workspace]);
  // What a save answered counts until it is read again: a second save changes the limit just made, never makes another.
  const [stored = [], store] = useStored(quotas.data?.items);
  const both = { ...props, quotas, stored, store };
  return (
    <>
      <LimitSection {...both} kind={PERSON} />
      <LimitSection {...both} kind={GROUP} />
    </>
  );
}

function LimitSection(props: {
  workspace: string;
  category: EquipmentCategory;
  kind: typeof PERSON | typeof GROUP;
  /** The workspace's quotas as they were read. */
  quotas: ApiState<{ items: QuotaOut[] }>;
  stored: readonly QuotaOut[];
  store(change: (stored: QuotaOut[] | undefined) => QuotaOut[]): void;
}) {
  const { t } = useI18n();
  const { library } = useClients();
  const status = useStatus();
  const [ask, question] = useAsk();
  const { category, kind, quotas, store } = props;
  const limits = props.stored.filter(isLimitOf(category.bookingType, kind.per));
  const found = limits[0];
  const perGroup = kind.per === 'group';

  const save = async (form: FormData) => {
    status.say(null);
    const text = String(form.get('hours') ?? '').trim();
    const period = form.get('period') === 'month' ? 'month' : 'week';
    const groups = perGroup ? groupsOf(form, 'group_ids') : [];
    if (text === '' && (found || groups.length === 0)) {
      if (!found) {
        status.say(t('app.admin.unchanged'));
        return;
      }
      const yes = await ask({
        title: t('app.equipment.settings.removeLimitTitle'),
        text: t(kind.remove, { category: category.name }),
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
    const problems: { path: string[]; code: string }[] = [];
    if (text === '' || !Number.isFinite(hours) || hours <= 0) {
      problems.push({ path: ['hours'], code: 'app.equipment.settings.perPersonInvalid' });
    }
    if (perGroup && groups.length === 0) problems.push({ path: ['group_ids'], code: 'app.quotas.groupsNone' });
    if (problems.length > 0) throw formProblem(problems);
    if (found) {
      const changes: QuotaPatch = {};
      if (hours !== found.allowance) changes.allowance = hours;
      if (period !== found.period) changes.period = period;
      if (perGroup && !sameGroups(groups, found.group_ids ?? [])) changes.group_ids = groups;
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
            name: t(kind.name, { category: category.name }),
            booking_type_ids: [category.bookingType],
            unit: 'hours',
            per: kind.per,
            ...(perGroup ? { group_ids: groups } : {}),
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
    <Section title={t(kind.title)} status={status}>
      <Loaded
        loading={quotas.loading && !quotas.data}
        problem={quotas.data ? null : quotas.problem}
        reload={quotas.reload}
      >
        {quotas.data && (
          <Form
            key={JSON.stringify([found?.id, found?.allowance, found?.period, found?.group_ids])}
            label={t(kind.title)}
            submit={t('app.save')}
            onSubmit={save}
          >
            {found && limitsNobody(found) && <Notice kind="warning">{t('app.quotas.noGroups')}</Notice>}
            {perGroup && (
              <GroupsField name="group_ids" hint={t('app.quotas.groupsHint')} groups={found?.group_ids ?? []} />
            )}
            <Field
              name="hours"
              label={t(kind.hours)}
              hint={t(kind.hint)}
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
            {perGroup && limits.length > 1 && (
              <Hint>{t('app.equipment.settings.perGroupMore', { count: limits.length - 1 })}</Hint>
            )}
          </Form>
        )}
      </Loaded>
      {question}
    </Section>
  );
}
