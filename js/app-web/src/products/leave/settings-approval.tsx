/**
 * How leave is approved, in Leave's Settings (M10 spec §5.3): whether HR approves after the manager, and how many of a
 * team may be away before a request warns. Both are parts of every leave type, so a save changes one type after
 * another; what was stored when one is refused shows afterwards, and saving again finishes it.
 */
import Typography from '@mui/material/Typography';
import { formProblem } from '../../admin/refusal';
import { unwrap } from '../../api/problems';
import type { BookingTypeOut, BookingTypePatch } from '../../api/types';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { CheckboxField, Field } from '../../ui/field';
import { Form } from '../../ui/form';
import { Notice } from '../../ui/notice';
import { useAsk } from '../parts/ask';
import { Section, useStatus } from '../parts/section';
import type { SectionProps } from './data';
import { countWaiting, hrStageOf, vacationQuota } from './settings-types';

type Stage = NonNullable<BookingTypeOut['approval_stages']>[number];
type Rule = BookingTypeOut['rules'][number];
type Concurrent = Extract<Rule, { kind: 'concurrent' }>;

const isManager = (stage: Stage | undefined) =>
  stage !== undefined && 'field' in stage.approvers && stage.approvers.field === 'manager';
const isHr = (stage: Stage | undefined) =>
  stage !== undefined && 'permission' in stage.approvers && stage.approvers.permission === 'booking.approve';

const needingApproval = (types: readonly BookingTypeOut[]) =>
  types.filter((type) => !type.archived && type.approval === 'required');

/**
 * Whether HR approves after the manager: for every type (`on`), for none (`off`), for some, as a save that failed
 * halfway leaves it (`mixed`), or some type has other steps than these two (`custom`); `none`: none needs approval.
 */
export function hrStage(types: readonly BookingTypeOut[]): 'on' | 'off' | 'mixed' | 'custom' | 'none' {
  const found = new Set(
    needingApproval(types).map((type) => {
      const stages = type.approval_stages ?? [];
      if (!isManager(stages[0]) || stages.length > 2) return 'custom';
      if (stages.length === 1) return 'off';
      return isHr(stages[1]) ? 'on' : 'custom';
    }),
  );
  if (found.has('custom')) return 'custom';
  if (found.size > 1) return 'mixed';
  const [only] = found;
  return only === 'on' || only === 'off' ? only : 'none';
}

/** One type after another: the server restarts the waiting requests of each. */
function usePatchTypes(reload: () => void) {
  const { library } = useClients();
  return async (changes: readonly { type: BookingTypeOut; body: BookingTypePatch }[]) => {
    try {
      for (const { type, body } of changes) {
        await unwrap(
          library.PATCH('/v1/booking-types/{booking_type_id}', {
            params: { path: { booking_type_id: type.id } },
            body,
          }),
        );
      }
    } finally {
      reload();
    }
  };
}

export function ApprovalSection(props: SectionProps) {
  const { t } = useI18n();
  const { library } = useClients();
  const { data, workspace } = props;
  const status = useStatus();
  const [ask, question] = useAsk();
  const patch = usePatchTypes(props.reload);
  const state = hrStage(data.types);
  const types = needingApproval(data.types);

  /** The requests at HR's step, a series once. */
  const waitingForHr = () => {
    const keys = new Set(types.flatMap((type) => (type.approval_stages ?? []).filter(isHr).map((stage) => stage.key)));
    const ids = new Set(types.map((type) => type.id));
    return countWaiting(
      library,
      workspace,
      (item) => ids.has(item.booking_type_id) && !!item.approval_stage && keys.has(item.approval_stage),
    );
  };

  const save = async (form: FormData) => {
    status.say(null);
    const wanted = form.get('hr') === 'on';
    const differing = types.filter((type) => isHr(type.approval_stages?.[1]) !== wanted);
    if (differing.length === 0) {
      status.say(t('app.admin.unchanged'));
      return;
    }
    if (!wanted) {
      const yes = await ask({
        title: t('app.leave.settings.hrOffTitle'),
        text: t('app.leave.settings.hrOffQuestion', { count: await waitingForHr() }),
        confirm: t('app.leave.settings.hrOffConfirm'),
      });
      if (!yes) return;
    }
    try {
      await patch(
        differing.map((type) => {
          const manager = (type.approval_stages ?? []).slice(0, 1);
          return { type, body: { approval_stages: wanted ? [...manager, hrStageOf(t)] : manager } as BookingTypePatch };
        }),
      );
    } catch (error) {
      status.refuse(error);
      return;
    }
    status.say(t('app.admin.saved'), true);
  };

  return (
    <Section title={t('app.leave.settings.approval')} status={status}>
      {state === 'none' && <Typography>{t('app.leave.settings.stagesNone')}</Typography>}
      {state === 'custom' && <Typography>{t('app.leave.settings.stagesCustom')}</Typography>}
      {state !== 'none' && state !== 'custom' && (
        <Form
          key={`${status.round} ${JSON.stringify(types.map((type) => type.approval_stages))}`}
          label={t('app.leave.settings.approval')}
          submit={t('app.save')}
          onSubmit={save}
        >
          {state === 'mixed' && <Notice kind="warning">{t('app.leave.settings.stagesMixed')}</Notice>}
          <CheckboxField
            name="hr"
            label={t('app.leave.settings.hrStep')}
            hint={t('app.leave.settings.hrStepHint')}
            defaultChecked={state === 'on'}
          />
        </Form>
      )}
      {question}
    </Section>
  );
}

/** The rule "at most N of a team away" of a type; one limited to some people (set in Advanced) isn't it. */
const teamRule = (type: BookingTypeOut) =>
  type.rules.find(
    (rule): rule is Concurrent => rule.kind === 'concurrent' && rule.scope === 'group' && !rule.resource_ids?.length,
  );

/**
 * What more than the limit does, as the types' rules say (Advanced can set either): `warn`, `reject`, or `mixed` when
 * they differ. Without a rule, `warn`: what Settings adds.
 */
function violationOf(types: readonly BookingTypeOut[]): 'warn' | 'reject' | 'mixed' {
  const found = new Set(
    types.flatMap((type) => {
      const rule = teamRule(type);
      return rule ? [rule.on_violation ?? 'reject'] : []; // the API's default
    }),
  );
  if (found.size > 1) return 'mixed';
  return found.has('reject') ? 'reject' : 'warn';
}

export function MaxAwaySection(props: SectionProps) {
  const { t } = useI18n();
  const { data } = props;
  const status = useStatus();
  const patch = usePatchTypes(props.reload);
  const quota = vacationQuota(data);
  const stored = new Set(data.types.flatMap((type) => teamRule(type)?.max ?? []));
  const differs = stored.size > 1;
  const value = stored.size === 1 ? String([...stored][0]) : '';
  const violation = violationOf(data.types);

  const save = async (form: FormData) => {
    status.say(null);
    const text = String(form.get('max') ?? '').trim();
    const max = Number(text);
    if (text !== '' && (!Number.isInteger(max) || max < 0 || max > 1000)) {
      throw formProblem([{ path: ['max'], code: 'app.leave.settings.maxAwayInvalid' }]);
    }
    const changes = data.types.flatMap((type) => {
      const rule = teamRule(type);
      let rules: Rule[] | null = null;
      if (text === '') {
        // Empty while the types differ is how the form starts, not a wish to remove the limits.
        if (rule && !differs) rules = type.rules.filter((item) => item !== rule);
      } else if (rule) {
        if (rule.max !== max) rules = type.rules.map((item) => (item === rule ? { ...rule, max } : item));
      } else if (quota?.booking_type_ids.includes(type.id)) {
        const booking_type_ids = data.types.map((item) => item.id);
        // A new rule does as the others do, so the hint stays true; as the presets' (a warning) when they differ.
        const on_violation = violation === 'reject' ? 'reject' : 'warn';
        rules = [
          ...type.rules,
          { kind: 'concurrent', max, scope: 'group', on_violation, booking_type_ids } as Concurrent,
        ];
      }
      return rules ? [{ type, body: { rules } as BookingTypePatch }] : [];
    });
    if (changes.length === 0) {
      status.say(t('app.admin.unchanged'));
      return;
    }
    try {
      await patch(changes);
    } catch (error) {
      status.refuse(error);
      return;
    }
    status.say(t('app.admin.saved'), true);
  };

  return (
    <Section title={t('app.leave.settings.maxAway')} status={status}>
      <Form
        key={`${status.round} ${[...stored].join(' ')}`}
        label={t('app.leave.settings.maxAway')}
        submit={t('app.save')}
        onSubmit={save}
      >
        {differs && <Notice kind="warning">{t('app.leave.settings.maxAwayDiffers')}</Notice>}
        <Field
          name="max"
          label={t('app.leave.settings.maxAwayPeople')}
          hint={t('app.leave.settings.maxAwayHint', { on: violation })}
          type="number"
          min={0}
          max={1000}
          defaultValue={value}
        />
      </Form>
    </Section>
  );
}
