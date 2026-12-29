/**
 * A category's limits per person and per group in Equipment's Settings (M10 spec §6.2): each a quota of its booking
 * type alone, in hours a week or a month, that refuses a booking past it, named "<category> per person" or "<category>
 * per group"; one per group names its groups, whose members share the hours. All there are show, and another one per
 * group, for other groups, is added in a dialog. Each is saved by itself, and all hold at once. Emptied, a limit is
 * deleted after one question. A quota made otherwise in Advanced (in days, of several categories, one that only warns)
 * isn't such a limit and is left alone.
 */

import AddOutlined from '@mui/icons-material/AddOutlined';
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import { useState } from 'react';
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
import { FormDialog } from '../../ui/form-dialog';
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

/** Several limits of a kind, a line between them. */
const Limits = styled('div')(({ theme }) => ({
  '& > form + form': {
    marginTop: 24,
    paddingTop: 24,
    borderTop: `1px solid ${(theme.vars ?? theme).palette.divider}`,
  },
}));

/** What a limit's form holds; the hours are null while none are entered. */
interface Entered {
  hours: number | null;
  period: 'week' | 'month';
  groups: string[];
}

function entered(form: FormData, perGroup: boolean): Entered {
  const text = String(form.get('hours') ?? '').trim();
  return {
    hours: text === '' ? null : Number(text),
    period: form.get('period') === 'month' ? 'month' : 'week',
    groups: perGroup ? groupsOf(form, 'group_ids') : [],
  };
}

/** The hours, once the form holds a limit; else what is missing is said at its fields. */
function hoursOf({ hours, groups }: Entered, perGroup: boolean): number {
  const problems: { path: string[]; code: string }[] = [];
  const valid = hours !== null && Number.isFinite(hours) && hours > 0;
  if (!valid) problems.push({ path: ['hours'], code: 'app.equipment.settings.perPersonInvalid' });
  if (perGroup && groups.length === 0) problems.push({ path: ['group_ids'], code: 'app.quotas.groupsNone' });
  if (!valid || problems.length > 0) throw formProblem(problems);
  return hours;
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
  const [adding, setAdding] = useState(false);
  const { category, kind, quotas, store } = props;
  const perGroup = kind.per === 'group';
  // The oldest first, so that each keeps its place when they are read again.
  const limits = props.stored
    .filter(isLimitOf(category.bookingType, kind.per))
    .sort((a, b) => a.created_at.localeCompare(b.created_at));

  const saved = () => {
    status.say(t('app.admin.saved'), true);
    quotas.reload();
  };

  /** "<category> per group", the next ones with a number: a refusal names the limit. */
  const freeName = () => {
    const taken = new Set(props.stored.map((quota) => quota.name));
    const first = t(kind.name, { category: category.name });
    let name = first;
    for (let number = 2; taken.has(name); number += 1) name = `${first} ${number}`;
    return name;
  };

  const create = async (limit: Entered) => {
    const hours = hoursOf(limit, perGroup);
    const made = await unwrap(
      library.POST('/v1/quotas', {
        body: {
          workspace_id: props.workspace,
          name: freeName(),
          booking_type_ids: [category.bookingType],
          unit: 'hours',
          per: kind.per,
          ...(perGroup ? { group_ids: limit.groups } : {}),
          period: limit.period,
          allowance: hours,
          on_exceed: 'reject',
        },
      }),
    );
    store((before = []) => [...before, made]);
    saved();
  };

  const remove = async (found: QuotaOut) => {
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
  };

  const change = async (found: QuotaOut, limit: Entered) => {
    const hours = hoursOf(limit, perGroup);
    const changes: QuotaPatch = {};
    if (hours !== found.allowance) changes.allowance = hours;
    if (limit.period !== found.period) changes.period = limit.period;
    if (perGroup && !sameGroups(limit.groups, found.group_ids ?? [])) changes.group_ids = limit.groups;
    if (Object.keys(changes).length === 0) {
      status.say(t('app.admin.unchanged'));
      return;
    }
    const changed = await unwrap(
      library.PATCH('/v1/quotas/{quota_id}', { params: { path: { quota_id: found.id } }, body: changes }),
    );
    store((before = []) => before.map((quota) => (quota.id === changed.id ? changed : quota)));
    saved();
  };

  const save = async (found: QuotaOut | undefined, form: FormData) => {
    status.say(null);
    const limit = entered(form, perGroup);
    if (found) return limit.hours === null ? remove(found) : change(found, limit);
    if (limit.hours === null && limit.groups.length === 0) return status.say(t('app.admin.unchanged'));
    return create(limit);
  };

  return (
    <Section title={t(kind.title)} status={status}>
      <Loaded
        loading={quotas.loading && !quotas.data}
        problem={quotas.data ? null : quotas.problem}
        reload={quotas.reload}
      >
        {quotas.data && (
          <Limits>
            {(limits.length > 0 ? limits : [undefined]).map((found, index) => (
              <Form
                key={JSON.stringify([found?.id, found?.allowance, found?.period, found?.group_ids])}
                label={limits.length > 1 ? `${t(kind.title)} ${index + 1}` : t(kind.title)}
                submit={t('app.save')}
                onSubmit={(form) => save(found, form)}
              >
                {found && limitsNobody(found) && <Notice kind="warning">{t('app.quotas.noGroups')}</Notice>}
                <LimitFields kind={kind} hint={t(kind.hint)} limit={found} />
              </Form>
            ))}
          </Limits>
        )}
        {perGroup && limits.length > 0 && (
          <Button startIcon={<AddOutlined />} onClick={() => setAdding(true)} sx={{ mt: 2 }}>
            {t('app.equipment.settings.addGroupLimit')}
          </Button>
        )}
      </Loaded>
      {adding && (
        <FormDialog
          title={t('app.equipment.settings.anotherGroupLimit')}
          submit={t('app.save')}
          onSubmit={(form) => {
            status.say(null);
            return create(entered(form, perGroup));
          }}
          onClose={() => setAdding(false)}
        >
          <LimitFields kind={kind} hint={t('app.equipment.settings.perGroupShared')} />
        </FormDialog>
      )}
      {question}
    </Section>
  );
}

function LimitFields(props: { kind: typeof PERSON | typeof GROUP; hint: string; limit?: QuotaOut | undefined }) {
  const { t } = useI18n();
  const { kind, limit } = props;
  return (
    <>
      {kind.per === 'group' && (
        <GroupsField name="group_ids" hint={t('app.quotas.groupsHint')} groups={limit?.group_ids ?? []} />
      )}
      <Field
        name="hours"
        label={t(kind.hours)}
        hint={props.hint}
        type="number"
        min={0}
        step="any"
        defaultValue={limit?.allowance ?? ''}
      />
      <SelectField
        name="period"
        label={t('app.equipment.settings.per')}
        options={PERIODS.map((value) => ({ value, label: t(`app.equipment.settings.per.${value}`) }))}
        defaultValue={limit?.period ?? 'week'}
      />
    </>
  );
}
