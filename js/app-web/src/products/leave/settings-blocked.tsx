/**
 * Blocked periods in Leave's Settings (M10 spec §5.3): the current and coming ones, the past ones folded, added, edited
 * and deleted in place, with the same form as the workspace's administration, in Leave's words.
 */
import { useState } from 'react';
import {
  atDays,
  blockedPeriodBody,
  knownOf,
  PeriodFields,
  readChoices,
  readPeriods,
} from '../../admin/blocked-periods';
import { unwrap } from '../../api/problems';
import type { BlockedPeriodIn, BlockedPeriodOut, BlockedPeriodPatch } from '../../api/types';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { ConfirmButton } from '../../ui/confirm-button';
import { Form } from '../../ui/form';
import { Loaded } from '../../ui/loaded';
import { Section, useStatus } from '../parts/section';
import type { SectionProps } from './data';
import { LeaveDays } from './days';

export function BlockedSection(props: Omit<SectionProps, 'reload'>) {
  const { t } = useI18n();
  const { library } = useClients();
  const { workspace } = props;
  const { zone } = props.data;
  const status = useStatus();
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const read = useApi(
    async (signal) => {
      const [periods, choices] = await Promise.all([
        readPeriods(library, signal, workspace),
        readChoices(library, signal, workspace),
      ]);
      return { periods: periods.items, choices };
    },
    [library, workspace],
  );
  const choices = read.data?.choices;
  const start = (id: string | 'new' | null) => {
    status.say(null);
    setEditing(id);
  };
  const cancel = (
    <button type="button" className="button" onClick={() => start(null)}>
      {t('app.cancel')}
    </button>
  );
  const saved = () => {
    setEditing(null);
    status.say(t('app.admin.saved'), true);
    read.reload();
  };

  const save = async (period: BlockedPeriodOut | null, form: FormData) => {
    const body = blockedPeriodBody(form, period, workspace, zone, knownOf(choices));
    try {
      if (!period) await unwrap(library.POST('/v1/blocked-periods', { body: body as BlockedPeriodIn }));
      else if (Object.keys(body).length > 0) {
        await unwrap(
          library.PATCH('/v1/blocked-periods/{blocked_period_id}', {
            params: { path: { blocked_period_id: period.id } },
            body: body as BlockedPeriodPatch,
          }),
        );
      }
    } catch (error) {
      throw atDays(error, form);
    }
    saved();
  };

  const remove = async (period: BlockedPeriodOut) => {
    status.say(null);
    try {
      await unwrap(
        library.DELETE('/v1/blocked-periods/{blocked_period_id}', {
          params: { path: { blocked_period_id: period.id } },
        }),
      );
    } catch (error) {
      status.refuse(error);
      read.reload();
      return;
    }
    status.say(t('app.blocked.deleted'), true);
    read.reload();
  };

  const names = new Map([
    ...(choices?.types ?? []).map((type) => [type.id, type.name] as const),
    ...(choices?.tree ?? []).map((row) => [row.node.id, row.name] as const),
  ]);
  const named = (ids: readonly string[], all: string) =>
    ids.length === 0 ? all : ids.flatMap((id) => names.get(id) || []).join(', ');
  const now = Date.now();
  const all = read.data?.periods ?? [];
  const coming = all.filter((item) => Date.parse(item.end) > now).sort((a, b) => a.start.localeCompare(b.start));
  const past = all.filter((item) => Date.parse(item.end) <= now).sort((a, b) => b.start.localeCompare(a.start));

  const list = (periods: readonly BlockedPeriodOut[]) => (
    <ul className="leave-types">
      {periods.map((period) => (
        <li key={period.id}>
          <h3>{period.name}</h3>
          <p>
            <LeaveDays start={period.start} end={period.end} zone={zone} />
          </p>
          <p className="field-hint">
            {[
              named(period.booking_type_ids, t('app.blocked.everyType')),
              named(period.node_ids, t('app.blocked.wholeTree')),
              t(`app.blocked.does.${period.on_violation}`),
            ].join(' · ')}
          </p>
          {period.description && <p>{period.description}</p>}
          {editing === period.id && choices ? (
            <Form
              label={t('app.leave.settings.editType', { name: period.name })}
              submit={t('app.save')}
              actions={cancel}
              onSubmit={(form) => save(period, form)}
            >
              <PeriodFields period={period} choices={choices} zone={zone} disabled={false} />
            </Form>
          ) : (
            <div className="row-actions">
              <button
                type="button"
                className="button"
                aria-label={t('app.leave.settings.editType', { name: period.name })}
                onClick={() => start(period.id)}
              >
                {t('app.leave.settings.edit')}
              </button>
              <ConfirmButton
                label={t('app.delete')}
                confirm={t('app.blocked.deleteConfirm')}
                onConfirm={() => void remove(period)}
              />
            </div>
          )}
        </li>
      ))}
    </ul>
  );

  return (
    <Section title={t('app.leave.settings.blocked')} status={status}>
      <p className="field-hint">{t('app.leave.settings.blockedHint')}</p>
      <Loaded loading={read.loading && !read.data} problem={read.problem} reload={read.reload}>
        {coming.length === 0 ? <p>{t('app.blocked.none')}</p> : list(coming)}
        {past.length > 0 && (
          <details className="past-periods">
            <summary>{t('app.blocked.past')}</summary>
            {list(past)}
          </details>
        )}
        {editing === 'new' && choices ? (
          <Form
            label={t('app.leave.settings.blockedAdd')}
            submit={t('app.leave.settings.addButton')}
            actions={cancel}
            onSubmit={(form) => save(null, form)}
          >
            <PeriodFields period={null} choices={choices} zone={zone} disabled={false} />
          </Form>
        ) : (
          <p>
            <button type="button" className="button" onClick={() => start('new')}>
              {t('app.leave.settings.blockedAdd')}
            </button>
          </p>
        )}
      </Loaded>
    </Section>
  );
}
