/**
 * A category's and an item's booking limits in Equipment's Settings (M10 spec §6.2, §3.7): how far ahead (`notice`) and
 * how long (`duration`) a booking may be, each at least and at most a whole number of minutes, hours, days, weeks or
 * months (a stored bound in no single unit is kept "As saved"; a maximum is at least 1). The category's of a kind is
 * the first rule of its booking type of that kind for every item that refuses a booking past it, as the plugin reads
 * it; other such rules of the kind, set in Advanced, are named and kept. An item's own of a kind is a rule limited to
 * it, which replaces the category's of that kind for it: each kind is its category's or its own. Both are saved
 * through the plugin's routes, which keep every other rule as it is stored: this page never sends a booking type's
 * rules. A bound left as it was is sent as it is stored (a year stays `P1Y`, not 12 months).
 */

import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { useState } from 'react';
import { ChoiceLine, ChoiceList } from '../../admin/choices';
import { DURATION_UNITS, type DurationUnit, joinDuration, splitDuration } from '../../admin/duration';
import { formProblem } from '../../admin/refusal';
import type { ProductsClient } from '../../api/clients';
import { ApiProblem, unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import type { BookingTypeOut } from '../../api/types';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { Field, FieldGroup, SelectField } from '../../ui/field';
import { Form } from '../../ui/form';
import { Hint } from '../../ui/hint';
import { Section, useStatus } from '../parts/section';
import { useStored } from '../use-stored';
import type { EquipmentCategory } from './data';
import type { EquipmentItem } from './tree';

type Rule = BookingTypeOut['rules'][number];
export type Kind = 'notice' | 'duration';
/** At least `min` and at most `max`, ISO 8601 durations; null: no bound. */
export type Bounds = components['schemas']['Bounds'];
/** Each kind's bounds; null: no rule of that kind (for an item: its category's). */
export type Limits = components['schemas']['RulesIn'];
type Bounded = Extract<Rule, { kind: Kind }>;
type End = 'min' | 'max';

const KINDS: readonly Kind[] = ['notice', 'duration'];
const ENDS: readonly End[] = ['min', 'max'];
const QUALIFIED = 'products.qualified';
/** The text of a maximum of zero, which the server refuses too (`value.invalid`, reason `zero`). */
const MAX_ZERO = 'app.equipment.settings.maxAtLeastOne';

const isKind = (rule: Rule, kind: Kind): rule is Bounded => rule.kind === kind;
/** A rule of the kind for every item that refuses a booking past it: one the category's can be. */
const isCategorys = (rule: Rule, kind: Kind): rule is Bounded =>
  isKind(rule, kind) && !rule.resource_ids?.length && (rule.on_violation ?? 'reject') === 'reject';

function boundsOf(rule: Bounded | undefined): Bounds | null {
  if (!rule) return null;
  const min = rule.min ?? null;
  const max = rule.max ?? null;
  return min === null && max === null ? null : { min, max };
}

/** The category's limits: the first rule of each kind for every item that refuses, as the plugin reads them. */
export function categoryLimits(rules: readonly Rule[]): Limits {
  const first = (kind: Kind) => rules.find((rule): rule is Bounded => isCategorys(rule, kind));
  return { notice: boundsOf(first('notice')), duration: boundsOf(first('duration')) };
}

/** The other rules of each kind for every item (set in Advanced): those that only warn, a second one; kept. */
export function otherCategoryRules(rules: readonly Rule[]): Record<Kind, Bounded[]> {
  const others = (kind: Kind) => {
    const first = rules.find((rule) => isCategorys(rule, kind));
    return rules.filter((rule): rule is Bounded => isKind(rule, kind) && !rule.resource_ids?.length && rule !== first);
  };
  return { notice: others('notice'), duration: others('duration') };
}

/** Whether a rule refuses a booking past it (one that only warns was set in Advanced, and stays there). */
const refuses = (rule: Bounded) => (rule.on_violation ?? 'reject') === 'reject';

/** An item's own limits: the rule of each kind limited to it that refuses, as the plugin reads them; null where it
 * follows its category's. */
export function itemLimits(rules: readonly Rule[], item: string): Limits {
  const own = (kind: Kind) =>
    rules.find(
      (rule): rule is Bounded => isKind(rule, kind) && refuses(rule) && (rule.resource_ids ?? []).includes(item),
    );
  return { notice: boundsOf(own('notice')), duration: boundsOf(own('duration')) };
}

/** The items that have notice or length rules of their own: the plugin's, or a warning set in Advanced. */
export function limitedItems(rules: readonly Rule[]): Set<string> {
  return new Set(
    rules.flatMap((rule) => (isKind(rule, 'notice') || isKind(rule, 'duration') ? (rule.resource_ids ?? []) : [])),
  );
}

/** Per kind, a rule limited to the item that only warns (set in Advanced): it applies to the item in place of its
 * category's, as any rule limited to it does, and the plugin leaves it alone. */
export function itemWarnings(rules: readonly Rule[], item: string): Record<Kind, Bounded | null> {
  const warning = (kind: Kind) =>
    rules.find(
      (rule): rule is Bounded => isKind(rule, kind) && !refuses(rule) && (rule.resource_ids ?? []).includes(item),
    ) ?? null;
  return { notice: warning('notice'), duration: warning('duration') };
}

/** Whether the booking type still checks qualifications (Advanced can remove the rule). */
export function qualificationChecked(rules: readonly Rule[]): boolean {
  return rules.some((rule) => rule.kind === 'plugin' && rule.name === QUALIFIED);
}

export function sameBounds(a: Bounds | null, b: Bounds | null): boolean {
  return (a?.min ?? null) === (b?.min ?? null) && (a?.max ?? null) === (b?.max ?? null);
}

const sameLimits = (a: Limits, b: Limits) => KINDS.every((kind) => sameBounds(a[kind], b[kind]));

/** Whether two ISO durations read as the same number of the same unit (`P1Y` and `P12M`, `P0D` and `PT0M`). */
function sameDuration(a: string, b: string): boolean {
  if (a === b) return true;
  const [left, right] = [splitDuration(a), splitDuration(b)];
  return left !== null && right !== null && left.amount === right.amount && left.unit === right.unit;
}

/**
 * The limits a form of these fields holds, of `kinds` (the others null); `stored`: what "As saved" keeps and what a
 * bound left as it was is sent as; `needed`: the kinds that must have a bound (an item's own). Throws its problems.
 */
export function limitsOf(
  data: FormData,
  stored: Limits,
  options: { kinds?: readonly Kind[]; needed?: readonly Kind[] } = {},
): Limits {
  const text = (name: string) => String(data.get(name) ?? '').trim();
  const problems: { path: string[]; code: string }[] = [];
  const read = (kind: Kind, end: End): string | null => {
    const at = `${kind}.${end}`;
    const before = stored[kind]?.[end] ?? null;
    const unit = text(`${at}.unit`);
    if (unit === 'saved') return before;
    const amount = text(`${at}.amount`);
    if (amount === '') return null;
    if (!/^\d+$/.test(amount)) {
      problems.push({ path: [kind, end], code: 'app.rules.wholeNumbers' });
      return null;
    }
    if (end === 'max' && Number(amount) === 0) {
      problems.push({ path: [kind, end], code: MAX_ZERO });
      return null;
    }
    const known = (DURATION_UNITS as readonly string[]).includes(unit) ? (unit as DurationUnit) : 'days';
    const made = joinDuration(Number(amount), known);
    return before !== null && sameDuration(made, before) ? before : made;
  };
  const limits: Limits = { notice: null, duration: null };
  for (const kind of options.kinds ?? KINDS) {
    const min = read(kind, 'min');
    const max = read(kind, 'max');
    limits[kind] = min === null && max === null ? null : { min, max };
    const unread = problems.some((problem) => problem.path[0] === kind);
    if (limits[kind] === null && !unread && options.needed?.includes(kind)) {
      problems.push({ path: [kind], code: 'app.equipment.settings.ownNeedsBound' });
    }
  }
  if (problems.length > 0) throw formProblem(problems);
  return limits;
}

/** A refusal with the server's of a maximum of zero said at that maximum, in this page's words. */
function zeroAtMax(error: unknown): unknown {
  if (!(error instanceof ApiProblem)) return error;
  const { problem } = error;
  const isZero = (item: NonNullable<typeof problem.errors>[number]) =>
    item.code === 'value.invalid' && item.params?.reason === 'zero';
  if (!problem.errors?.some(isZero)) return error;
  const errors = problem.errors.map((item) => {
    if (!isZero(item)) return item;
    const path = item.path[0] === 'body' ? item.path.slice(1) : item.path;
    const kind = KINDS.find((found) => found === path[0]);
    return { code: MAX_ZERO, path: kind ? [kind, 'max'] : path, params: {} };
  });
  return new ApiProblem({ ...problem, errors }, error.handled);
}

/** Of the number and the unit: their group's name stands over both, and only who can't see it has to be told more. */
const UNSEEN_LABELS = {
  '& .MuiInputLabel-root': {
    position: 'absolute',
    width: '1px',
    height: '1px',
    margin: '-1px',
    overflow: 'hidden',
    clipPath: 'inset(50%)',
    whiteSpace: 'nowrap',
  },
} as const;

/** A bound: a whole number and a unit, or the stored value "As saved". A maximum is at least 1. */
function Bound(props: {
  at: string;
  end: End;
  legend: string;
  value: string | null;
  unit: DurationUnit;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const split = props.value ? splitDuration(props.value) : null;
  const saved = props.value && !split ? props.value : null;
  const [unit, setUnit] = useState<string>(saved ? 'saved' : (split?.unit ?? props.unit));
  return (
    <FieldGroup name={props.at} legend={props.legend} sx={{ flex: '0 1 13rem' }}>
      <Box sx={{ display: 'flex', gap: 1, position: 'relative', ...UNSEEN_LABELS }}>
        <Box hidden={unit === 'saved'} sx={{ flex: '0 0 5rem', '&[hidden]': { display: 'none' } }}>
          <Field
            name={`${props.at}.amount`}
            label={t('app.rules.number')}
            type="number"
            min={props.end === 'max' ? '1' : '0'}
            step="1"
            inputMode="numeric"
            defaultValue={split?.amount ?? ''}
            disabled={props.disabled || unit === 'saved'}
          />
        </Box>
        <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
          <SelectField
            name={`${props.at}.unit`}
            label={t('app.rules.unit')}
            options={[
              ...(saved ? [{ value: 'saved', label: t('app.rules.asSaved', { value: saved }) }] : []),
              ...DURATION_UNITS.map((item) => ({ value: item, label: t(`app.rules.unit.${item}`) })),
            ]}
            value={unit}
            disabled={props.disabled}
            onChange={setUnit}
          />
        </Box>
      </Box>
    </FieldGroup>
  );
}

/** A kind's at least and at most, filled with `bounds`. */
function KindBounds(props: { kind: Kind; bounds: Bounds | null; disabled?: boolean }) {
  const { t } = useI18n();
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: '12px 16px' }}>
      {ENDS.map((end) => (
        <Bound
          key={end}
          at={`${props.kind}.${end}`}
          end={end}
          legend={t(end === 'min' ? 'app.equipment.settings.atLeast' : 'app.equipment.settings.atMost')}
          value={props.bounds?.[end] ?? null}
          unit={props.kind === 'notice' ? 'days' : 'hours'}
          disabled={props.disabled ?? false}
        />
      ))}
    </Box>
  );
}

const DURATION_PART = /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;
const PART_UNITS = ['year', 'month', 'week', 'day', 'hour', 'minute', 'second'] as const;

/** An ISO 8601 duration in words ("1 day", "1 day, 2 hours"); anything else as it is. */
function durationWords(iso: string, language: string): string {
  const match = iso.endsWith('T') ? null : DURATION_PART.exec(iso);
  if (!match) return iso;
  const parts = PART_UNITS.flatMap((unit, index) => {
    const amount = Number(match[index + 1] ?? 0);
    return amount > 0
      ? [new Intl.NumberFormat(language, { style: 'unit', unit, unitDisplay: 'long' }).format(amount)]
      : [];
  });
  if (parts.length === 0)
    return new Intl.NumberFormat(language, { style: 'unit', unit: 'minute', unitDisplay: 'long' }).format(0);
  return new Intl.ListFormat(language, { style: 'long', type: 'unit' }).format(parts);
}

/** A rule's bounds in words: "at least 1 day and at most 60 days". */
function useBoundsWords(): (rule: Bounded) => string {
  const { t, language } = useI18n();
  return (rule) => {
    const min = rule.min ? durationWords(rule.min, language) : null;
    const max = rule.max ? durationWords(rule.max, language) : null;
    return min !== null && max !== null
      ? t('app.equipment.settings.boundsBoth', { min, max })
      : min !== null
        ? t('app.equipment.settings.boundsMin', { min })
        : t('app.equipment.settings.boundsMax', { max: max ?? '' });
  };
}

/** A rule set in Advanced, beside the category's of its kind, said in words: its bounds, and whether it only warns. */
function OtherRule(props: { rule: Bounded }) {
  const { t } = useI18n();
  const boundsOf = useBoundsWords();
  const warns = props.rule.on_violation === 'warn' ? 'yes' : 'no';
  return (
    <Typography variant="body2" sx={{ mt: 1, color: 'text.secondary' }}>
      {t('app.equipment.settings.alsoSet', { bounds: boundsOf(props.rule), warns })}
    </Typography>
  );
}

/** How far ahead and how long, each at least and at most, filled with `limits`; `others`: rules set in Advanced. */
export function LimitsFields(props: { limits: Limits; others?: Record<Kind, Bounded[]> }) {
  const { t } = useI18n();
  return (
    <>
      {KINDS.map((kind) => (
        <FieldGroup
          key={kind}
          name={kind}
          legend={t(`app.equipment.settings.${kind}`)}
          hint={t(`app.equipment.settings.${kind}Hint`)}
        >
          <KindBounds kind={kind} bounds={props.limits[kind]} />
          {props.others?.[kind].map((rule, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the rules have no id; their order is the stored one.
            <OtherRule key={index} rule={rule} />
          ))}
        </FieldGroup>
      ))}
    </>
  );
}

/** The category's limits, as they are stored, through the plugin (which also puts the qualification check back). */
export async function putCategoryLimits(
  products: ProductsClient,
  category: string,
  limits: Limits,
): Promise<BookingTypeOut> {
  try {
    return await unwrap(
      products.PUT('/v1/plugins/products/equipment/categories/{resource_type_id}/rules', {
        params: { path: { resource_type_id: category } },
        body: limits,
      }),
    );
  } catch (error) {
    throw zeroAtMax(error);
  }
}

async function putItemLimits(products: ProductsClient, item: string, limits: Limits): Promise<BookingTypeOut> {
  try {
    return await unwrap(
      products.PUT('/v1/plugins/products/equipment/items/{resource_id}/rules', {
        params: { path: { resource_id: item } },
        body: limits,
      }),
    );
  } catch (error) {
    throw zeroAtMax(error);
  }
}

export function CategoryLimitsSection(props: {
  category: EquipmentCategory;
  type: BookingTypeOut;
  saved(answer: BookingTypeOut): void;
}) {
  const { t } = useI18n();
  const { products } = useClients();
  const status = useStatus();
  const stored = categoryLimits(props.type.rules);

  const save = async (form: FormData) => {
    status.say(null);
    const limits = limitsOf(form, stored);
    if (sameLimits(limits, stored)) {
      status.say(t('app.admin.unchanged'));
      return;
    }
    const answer = await putCategoryLimits(products, props.category.id, limits);
    status.say(t('app.admin.saved'), true);
    props.saved(answer);
  };

  return (
    <Section title={t('app.equipment.settings.limits')} status={status}>
      <Form
        key={JSON.stringify(stored)}
        label={t('app.equipment.settings.limits')}
        submit={t('app.save')}
        onSubmit={save}
      >
        <Hint sx={{ mb: 1.5 }}>{t('app.equipment.settings.limitsHint')}</Hint>
        <LimitsFields limits={stored} others={otherCategoryRules(props.type.rules)} />
      </Form>
    </Section>
  );
}

type Mode = 'category' | 'own';

export function ItemLimitsSection(props: { item: EquipmentItem; type: BookingTypeOut; reload(): void }) {
  const { t } = useI18n();
  const status = useStatus();
  const [type, store] = useStored(props.type);
  const own = itemLimits(type.rules, props.item.id);
  return (
    <Section title={t('app.equipment.settings.limits')} status={status}>
      <ItemLimitsForm
        key={JSON.stringify([own, categoryLimits(type.rules)])}
        item={props.item}
        type={type}
        say={status.say}
        saved={(answer) => {
          store(() => answer);
          status.say(t('app.admin.saved'), true);
          props.reload();
        }}
      />
    </Section>
  );
}

function ItemLimitsForm(props: {
  item: EquipmentItem;
  type: BookingTypeOut;
  say(note: string | null, focus?: boolean): void;
  /** The server's answer to a save. */
  saved(answer: BookingTypeOut): void;
}) {
  const { t } = useI18n();
  const { products } = useClients();
  const category = categoryLimits(props.type.rules);
  const own = itemLimits(props.type.rules, props.item.id);
  const warnings = itemWarnings(props.type.rules, props.item.id);
  const boundsWords = useBoundsWords();
  const [modes, setModes] = useState<Record<Kind, Mode>>({
    notice: own.notice ? 'own' : 'category',
    duration: own.duration ? 'own' : 'category',
  });
  // A kind of its own starts from what it has, else from its category's.
  const prefill: Limits = { notice: own.notice ?? category.notice, duration: own.duration ?? category.duration };

  const save = async (form: FormData) => {
    props.say(null);
    const kinds = KINDS.filter((kind) => modes[kind] === 'own');
    // "Same as its category" is null: no rule of its own of that kind.
    const wanted = limitsOf(form, prefill, { kinds, needed: kinds });
    if (sameLimits(wanted, own)) {
      props.say(t('app.admin.unchanged'));
      return;
    }
    props.saved(await putItemLimits(products, props.item.id, wanted));
  };

  return (
    <Form label={t('app.equipment.settings.limits')} submit={t('app.save')} onSubmit={save}>
      {KINDS.some((kind) => modes[kind] === 'own') && (
        <Hint sx={{ mb: 1.5 }}>{t('app.equipment.settings.ownLimitsHint')}</Hint>
      )}
      {KINDS.map((kind) => (
        <FieldGroup
          key={kind}
          name={kind}
          legend={t(`app.equipment.settings.${kind}`)}
          hint={t(`app.equipment.settings.${kind}Hint`)}
        >
          {warnings[kind] && (
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              {t('app.equipment.settings.warnedInAdvanced', { bounds: boundsWords(warnings[kind]) })}
            </Typography>
          )}
          <ChoiceList sx={{ mb: 1 }}>
            {(['category', 'own'] as const).map((mode) => (
              <ChoiceLine
                key={mode}
                kind="radio"
                name={`${kind}.mode`}
                value={mode}
                label={t(
                  mode === 'own' ? 'app.equipment.settings.ownLimitsChoice' : 'app.equipment.settings.sameAsCategory',
                )}
                checked={modes[kind] === mode}
                disabled={warnings[kind] !== null}
                onChange={() => setModes((before) => ({ ...before, [kind]: mode }))}
              />
            ))}
          </ChoiceList>
          <KindBounds
            key={modes[kind]}
            kind={kind}
            bounds={modes[kind] === 'own' ? prefill[kind] : category[kind]}
            disabled={modes[kind] === 'category'}
          />
        </FieldGroup>
      ))}
    </Form>
  );
}
