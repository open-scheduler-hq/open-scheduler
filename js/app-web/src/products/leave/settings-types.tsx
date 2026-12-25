/**
 * The leave types in Leave's Settings (M10 spec §5.2, §5.3): each with what holds for it, edited in its place, archived
 * and restored; a new one in one request. An edit may be two (the type, then whether it counts): when the second is
 * refused, the form shows what is stored now, with the refusal. Turning "Needs approval" off leaves the type's waiting
 * requests waiting: the form says how many, and so does "Saved.".
 */
import AddOutlined from '@mui/icons-material/AddOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import type { ApiClient, Booking, Problem } from '@open-scheduler/core';
import { useEffect, useRef, useState } from 'react';
import { RowActions } from '../../admin/list';
import { problemOf, unwrap } from '../../api/problems';
import type { BookingTypeOut, BookingTypePatch } from '../../api/types';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { readAll } from '../../reads/pages';
import { EntryText, Rows, Wide } from '../../reads/rows';
import { useClients } from '../../session/session';
import { CheckboxField, Field } from '../../ui/field';
import { Form } from '../../ui/form';
import { Hint } from '../../ui/hint';
import { Notice } from '../../ui/notice';
import { Section, useStatus } from '../parts/section';
import type { LeaveData, SectionProps } from './data';
import { EntryName } from './parts';

type Stages = NonNullable<BookingTypePatch['approval_stages']>;
type Translate = (code: string, params?: Record<string, unknown>) => string;

/** The allowance "counts" is about: the product's own (`PUT …/counts` changes that one). */
export const vacationQuota = (data: LeaveData) =>
  data.quotas.find((quota) => quota.external_id === 'products.leave.vacation_days') ?? null;

/** How many requests in Leave wait that `keep` takes, a series once. */
export async function countWaiting(
  library: ApiClient,
  workspace: string,
  keep: (item: Booking) => boolean,
  signal?: AbortSignal,
): Promise<number> {
  const requested = await readAll((cursor) =>
    unwrap(
      library.GET('/v1/bookings', {
        params: {
          query: { workspace_id: workspace, status: ['requested'], limit: 200, ...(cursor ? { cursor } : {}) },
        },
        signal,
      }),
    ),
  );
  return new Set(requested.filter(keep).map((item) => item.series_id ?? item.id)).size;
}

export const HR_STAGE_KEY = 'hr';
export const managerStage = (t: Translate): Stages[number] => ({
  key: 'manager',
  label: t('app.leave.settings.stage.manager'),
  approvers: { field: 'manager' },
});
export const hrStageOf = (t: Translate): Stages[number] => ({
  key: HR_STAGE_KEY,
  label: t('app.leave.settings.stage.hr'),
  approvers: { permission: 'booking.approve' },
});

/** The steps of a type that needs approval from now on: the other types', else its own from before, else both. */
function stagesFor(type: BookingTypeOut, types: readonly BookingTypeOut[], t: Translate): Stages {
  const other = types.find(
    (item) => item.id !== type.id && !item.archived && item.approval === 'required' && item.approval_stages?.length,
  );
  const own = type.approval_stages ?? [];
  const found = other?.approval_stages ?? (own.length > 0 ? own : [managerStage(t), hrStageOf(t)]);
  return found as Stages;
}

const on = (data: FormData, name: string) => data.get(name) === 'on';

function typeChanges(
  data: FormData,
  type: BookingTypeOut,
  types: readonly BookingTypeOut[],
  t: Translate,
): BookingTypePatch {
  const changes: BookingTypePatch = {};
  const name = String(data.get('name') ?? '').trim();
  const color = String(data.get('color') ?? '').toLowerCase();
  if (name !== type.name) changes.name = name;
  if (color && color !== type.color.toLowerCase()) changes.color = color;
  if (on(data, 'approval') !== (type.approval === 'required')) {
    changes.approval = on(data, 'approval') ? 'required' : 'none';
    if (on(data, 'approval')) changes.approval_stages = stagesFor(type, types, t);
  }
  if (on(data, 'half_days') !== (type.granularity === 'half_day')) {
    changes.granularity = on(data, 'half_days') ? 'half_day' : 'day';
  }
  if (on(data, 'private') !== (type.privacy === 'private')) {
    changes.privacy = on(data, 'private') ? 'private' : 'public';
    if (on(data, 'private') && !type.private_label) changes.private_label = t('app.leave.privateLabel');
  }
  return changes;
}

function Switches(props: {
  type: BookingTypeOut | null;
  counts: boolean | null;
  /** The type's requests waiting now; null when unknown. */
  waiting?: number | null;
}) {
  const { t } = useI18n();
  const { type, waiting } = props;
  const [approval, setApproval] = useState(type ? type.approval === 'required' : true);
  const [secret, setSecret] = useState(type?.privacy === 'private');
  return (
    <>
      {/* With its field, so that the line takes no room while it says nothing. */}
      <div>
        <CheckboxField
          name="approval"
          label={t('app.leave.settings.fact.approval')}
          defaultChecked={approval}
          onChange={setApproval}
        />
        <Hint role="status">
          {!approval && type?.approval === 'required' && waiting
            ? t('app.leave.settings.waiting', { count: waiting })
            : null}
        </Hint>
      </div>
      {props.counts !== null && (
        <CheckboxField name="counts" label={t('app.leave.settings.fact.counts')} defaultChecked={props.counts} />
      )}
      <CheckboxField
        name="half_days"
        label={t('app.leave.settings.fact.half')}
        defaultChecked={type ? type.granularity === 'half_day' : true}
      />
      <div>
        <CheckboxField
          name="private"
          label={t('app.leave.settings.fact.private')}
          hint={t('app.leave.settings.privateHint', { label: type?.private_label || t('app.leave.privateLabel') })}
          defaultChecked={secret}
          onChange={setSecret}
        />
        <Hint role="status">{approval && secret && t('app.leave.settings.privateApproval')}</Hint>
      </div>
    </>
  );
}

export function TypesSection(props: SectionProps) {
  const { t, translator } = useI18n();
  const { library, products } = useClients();
  const { data, reload } = props;
  const status = useStatus();
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [refusal, setRefusal] = useState<{ id: string; problem: Problem } | null>(null);
  /** Counts the forms started over, to show what is stored in place of what was typed. */
  const [round, setRound] = useState(0);
  const quota = vacationQuota(data);
  const alert = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (refusal) alert.current?.focus();
  }, [refusal]);
  // The requests waiting for the type being edited, when it needs approval: they stay waiting if that's turned off.
  const asked = data.types.find((type) => type.id === editing && type.approval === 'required')?.id ?? null;
  const waiting = useApi(
    (signal) =>
      asked
        ? countWaiting(library, props.workspace, (item) => item.booking_type_id === asked, signal)
        : Promise.resolve(null),
    [library, props.workspace, asked],
  );
  const count = waiting.loading ? null : (waiting.data ?? null);

  const patch = (type: BookingTypeOut, body: BookingTypePatch) =>
    unwrap(
      library.PATCH('/v1/booking-types/{booking_type_id}', { params: { path: { booking_type_id: type.id } }, body }),
    );
  const refuse = (id: string, error: unknown) => {
    const found = problemOf(error);
    if (!found.handled) setRefusal({ id, problem: found.problem });
  };
  const start = (id: string | 'new' | null) => {
    setRefusal(null);
    status.say(null);
    setEditing(id);
  };
  const cancel = <Button onClick={() => start(null)}>{t('app.cancel')}</Button>;

  const save = async (type: BookingTypeOut, form: FormData) => {
    setRefusal(null);
    const changes = typeChanges(form, type, data.types, t);
    const counted = quota?.booking_type_ids.includes(type.id) ?? false;
    if (Object.keys(changes).length > 0) await patch(type, changes); // a refusal is the form's: nothing was stored
    if (quota && on(form, 'counts') !== counted) {
      try {
        await unwrap(
          products.PUT('/v1/plugins/products/leave/types/{booking_type_id}/counts', {
            params: { path: { booking_type_id: type.id } },
            body: { counts: on(form, 'counts') },
          }),
        );
      } catch (error) {
        refuse(type.id, error);
        setRound((value) => value + 1);
        reload();
        return;
      }
    }
    setEditing(null);
    const left = changes.approval === 'none' ? count : null;
    status.say(left ? t('app.leave.settings.savedWaiting', { count: left }) : t('app.admin.saved'), true);
    reload();
  };

  const add = async (form: FormData) => {
    await unwrap(
      products.POST('/v1/plugins/products/leave/types', {
        body: {
          name: String(form.get('name') ?? '').trim(),
          counts: on(form, 'counts'),
          approval: on(form, 'approval'),
          half_days: on(form, 'half_days'),
          private: on(form, 'private'),
        },
      }),
    );
    setEditing(null);
    status.say(t('app.admin.saved'), true);
    reload();
  };

  const archive = async (type: BookingTypeOut) => {
    start(null);
    try {
      await patch(type, { archived: !type.archived });
      status.say(t('app.admin.saved'));
      reload();
    } catch (error) {
      refuse(type.id, error);
    }
  };

  const facts = (type: BookingTypeOut) =>
    [
      type.archived && 'archived',
      type.approval === 'required' && 'approval',
      quota?.booking_type_ids.includes(type.id) && 'counts',
      type.granularity === 'half_day' && 'half',
      type.privacy === 'private' && 'private',
      type.privacy === 'private' && type.approval === 'required' && 'onlyHr',
    ]
      .filter((fact) => typeof fact === 'string')
      .map((fact) => t(`app.leave.settings.fact.${fact}`))
      .join(' · ');

  return (
    <Section title={t('app.leave.settings.types')} status={status}>
      <Rows>
        {data.types.map((type) => (
          <li key={type.id}>
            <EntryText>
              <EntryName color={type.color}>{type.name}</EntryName>
              {facts(type) && <Hint>{facts(type)}</Hint>}
            </EntryText>
            {refusal?.id === type.id && (
              <Wide>
                <Notice kind="error" tabIndex={-1} ref={alert}>
                  {translator.formatProblem(refusal.problem)}
                </Notice>
              </Wide>
            )}
            {editing === type.id ? (
              <Wide>
                <Form
                  key={`${round} ${type.updated_at} ${JSON.stringify([type, quota?.booking_type_ids])}`}
                  label={t('app.leave.settings.editType', { name: type.name })}
                  submit={t('app.save')}
                  actions={cancel}
                  onSubmit={(form) => save(type, form)}
                >
                  <Field
                    name="name"
                    label={t('app.leave.settings.name')}
                    defaultValue={type.name}
                    required
                    maxLength={200}
                  />
                  <Field
                    name="color"
                    type="color"
                    label={t('app.leave.settings.color')}
                    defaultValue={type.color.toLowerCase()}
                  />
                  <Switches
                    type={type}
                    counts={quota ? quota.booking_type_ids.includes(type.id) : null}
                    waiting={count}
                  />
                </Form>
              </Wide>
            ) : (
              <RowActions>
                <Button
                  aria-label={t('app.leave.settings.editType', { name: type.name })}
                  onClick={() => start(type.id)}
                >
                  {t('app.leave.settings.edit')}
                </Button>
                <Button
                  aria-label={t(`app.leave.settings.${type.archived ? 'restoreType' : 'archiveType'}`, {
                    name: type.name,
                  })}
                  onClick={() => void archive(type)}
                >
                  {t(`app.leave.settings.${type.archived ? 'restore' : 'archive'}`)}
                </Button>
              </RowActions>
            )}
          </li>
        ))}
      </Rows>
      <Box sx={{ mt: 2 }}>
        {editing === 'new' ? (
          <Form
            label={t('app.leave.settings.add')}
            submit={t('app.leave.settings.addButton')}
            actions={cancel}
            onSubmit={add}
          >
            <Field name="name" label={t('app.leave.settings.name')} required maxLength={200} />
            <Switches type={null} counts={quota ? false : null} />
          </Form>
        ) : (
          <Button startIcon={<AddOutlined />} onClick={() => start('new')}>
            {t('app.leave.settings.add')}
          </Button>
        )}
      </Box>
    </Section>
  );
}
