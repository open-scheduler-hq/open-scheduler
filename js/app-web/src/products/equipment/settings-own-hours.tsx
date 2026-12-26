/**
 * A category's or an item's opening hours in Equipment's Settings (M10 spec §6.2): those it follows (the general ones,
 * or its category's), or weeks of its own, a calendar under the general one, so the general public holidays and closed
 * days still apply. A closing time before the opening is said at its field before anything is sent.
 */
import { useState } from 'react';
import { ChoiceLine, ChoiceList } from '../../admin/choices';
import { formProblem } from '../../admin/refusal';
import { normalWeeks, WeekEditor } from '../../admin/week-editor';
import type { ProductsClient } from '../../api/clients';
import { unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import type { WeekPatternIn } from '../../api/types';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { FieldGroup } from '../../ui/field';
import { Form } from '../../ui/form';
import { Loaded } from '../../ui/loaded';
import { Section, useStatus } from '../parts/section';
import { useStored } from '../use-stored';
import { type Problem, readWeeks } from './settings-hours';

type OwnHours = components['schemas']['OwnHoursOut'];

/** Whose own opening hours: a category's (by its id) or an item's. */
export type HoursOf = { category: string } | { item: string };

function readOwn(products: ProductsClient, of: HoursOf, signal: AbortSignal): Promise<OwnHours> {
  if ('item' in of) {
    return unwrap(
      products.GET('/v1/plugins/products/equipment/items/{resource_id}/hours', {
        params: { path: { resource_id: of.item } },
        signal,
      }),
    );
  }
  return unwrap(
    products.GET('/v1/plugins/products/equipment/categories/{resource_type_id}/hours', {
      params: { path: { resource_type_id: of.category } },
      signal,
    }),
  );
}

function putOwn(products: ProductsClient, of: HoursOf, weeks: WeekPatternIn[]) {
  if ('item' in of) {
    return unwrap(
      products.PUT('/v1/plugins/products/equipment/items/{resource_id}/hours', {
        params: { path: { resource_id: of.item } },
        body: { weeks },
      }),
    );
  }
  return unwrap(
    products.PUT('/v1/plugins/products/equipment/categories/{resource_type_id}/hours', {
      params: { path: { resource_type_id: of.category } },
      body: { weeks },
    }),
  );
}

function deleteOwn(products: ProductsClient, of: HoursOf) {
  if ('item' in of) {
    return unwrap(
      products.DELETE('/v1/plugins/products/equipment/items/{resource_id}/hours', {
        params: { path: { resource_id: of.item } },
      }),
    );
  }
  return unwrap(
    products.DELETE('/v1/plugins/products/equipment/categories/{resource_type_id}/hours', {
      params: { path: { resource_type_id: of.category } },
    }),
  );
}

type Mode = 'follow' | 'own';

/**
 * A category's or an item's opening hours: those it follows (the general ones, or its category's), or its own.
 * `onSaved`: after they are saved (an item's calendar changed: Equipment's tree is read again).
 */
export function OwnHoursSection(props: { of: HoursOf; onSaved?(): void }) {
  const { t } = useI18n();
  const { products } = useClients();
  const status = useStatus();
  const key = JSON.stringify(props.of);
  // `props.of` is a new object each render; `key` changes only when it names another category or item.
  const read = useApi((signal) => readOwn(products, props.of, signal), [products, key]);
  const [stored, store] = useStored(read.data);

  const save = async (form: FormData) => {
    if (!stored) return;
    status.say(null);
    if (form.get('hours_mode') === 'own') {
      const problems: Problem[] = [];
      const weeks = readWeeks(form, 'weeks', problems);
      if (problems.length > 0 || !weeks) throw formProblem(problems);
      if (
        stored.own &&
        JSON.stringify(normalWeeks(weeks)) === JSON.stringify(normalWeeks(stored.weeks as WeekPatternIn[]))
      ) {
        status.say(t('app.admin.unchanged'));
        return;
      }
      const made = await putOwn(products, props.of, weeks);
      store(() => ({ own: true, ...made }));
    } else {
      if (!stored.own) {
        status.say(t('app.admin.unchanged'));
        return;
      }
      await deleteOwn(products, props.of);
      store(() => ({ ...stored, own: false }));
    }
    status.say(t('app.admin.saved'), true);
    read.reload();
    props.onSaved?.();
  };

  return (
    <Section title={t('app.equipment.settings.hours')} status={status}>
      <Loaded loading={read.loading && !stored} problem={stored ? null : read.problem} reload={read.reload}>
        {stored && (
          <Form
            key={JSON.stringify(stored)}
            label={t('app.equipment.settings.hours')}
            submit={t('app.save')}
            onSubmit={save}
          >
            <OwnHoursFields stored={stored} follows={'item' in props.of ? 'category' : 'general'} />
          </Form>
        )}
      </Loaded>
    </Section>
  );
}

function OwnHoursFields(props: { stored: OwnHours; follows: 'general' | 'category' }) {
  const { t } = useI18n();
  const [mode, setMode] = useState<Mode>(props.stored.own ? 'own' : 'follow');
  const labels: Record<Mode, string> = {
    follow: t(
      props.follows === 'general' ? 'app.equipment.settings.generalHours' : 'app.equipment.settings.categoryHours',
    ),
    own: t('app.equipment.settings.ownHours'),
  };
  return (
    <FieldGroup
      name="weeks"
      legend={t('app.equipment.settings.whichHours')}
      hint={t('app.equipment.settings.ownHoursHint')}
    >
      <ChoiceList>
        {(['follow', 'own'] as const).map((item) => (
          <ChoiceLine
            key={item}
            kind="radio"
            name="hours_mode"
            value={item}
            label={labels[item]}
            checked={mode === item}
            onChange={() => setMode(item)}
          />
        ))}
      </ChoiceList>
      <div hidden={mode !== 'own'}>
        <WeekEditor
          name="weeks"
          defaultValue={props.stored.weeks as WeekPatternIn[]}
          none={t('app.equipment.settings.closed')}
        />
      </div>
    </FieldGroup>
  );
}
