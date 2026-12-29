/**
 * The leave types in Leave's Settings (M10 spec §5.2, §5.3): each with what holds for it, added and edited in a dialog,
 * archived and restored; a new one in one request. An edit may be two (the type, then what it counts against, once the
 * reader knows what that does): when the second is refused, the dialog says so, and saving again sends only what isn't
 * stored yet. What the reader agreed to is sent along, and when the change does something else by then (leave was booked
 * meanwhile), nothing of it is stored and they are asked again. Turning "Needs approval" off leaves the type's waiting
 * requests waiting: the dialog says how many, and so does "Saved.".
 */
import AddOutlined from '@mui/icons-material/AddOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import type { ApiClient, Booking, Problem } from '@open-scheduler/core';
import { useEffect, useRef, useState } from 'react';
import { RowActions } from '../../admin/list';
import { ApiProblem, problemOf, unwrap } from '../../api/problems';
import type { BookingTypeOut, BookingTypePatch } from '../../api/types';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { readAll } from '../../reads/pages';
import { EntryText, Rows, Wide } from '../../reads/rows';
import { useClients } from '../../session/session';
import { CheckboxField, Field } from '../../ui/field';
import { useFocusRow } from '../../ui/focus-row';
import { FormDialog } from '../../ui/form-dialog';
import { Hint } from '../../ui/hint';
import { Notice } from '../../ui/notice';
import { useAsk } from '../parts/ask';
import { Section, useStatus } from '../parts/section';
import type { SectionProps } from './data';
import { EntryName } from './parts';
import {
  type CountsAgainst,
  type CountsAgainstOut,
  CountsField,
  countsFact,
  countsTyped,
  matters,
  namedAfter,
  whatItDoes,
} from './settings-counts';

type Stages = NonNullable<BookingTypePatch['approval_stages']>;
type Translate = (code: string, params?: Record<string, unknown>) => string;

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

/** The change does something else by now than the reader agreed to. */
const CHANGED = 'products.leave_counts_changed';
/** A name another allowance has: the type's own takes the type's. */
const TAKEN = 'products.leave_allowance_name_taken';
const NAME_TAKEN = { [TAKEN]: 'name' } as const;

/** The same, said at what the type counts against: the reader left the type's name alone, and asked for an allowance. */
function takenAtCounts(error: unknown): unknown {
  const { problem } = problemOf(error);
  if (problem.code !== TAKEN) return error;
  const item = { code: 'app.leave.settings.countsNamed', path: ['counts'], params: problem.params };
  return new ApiProblem({ ...problem, errors: [item] });
}

/** A leave type in a dialog; none for a new one. */
function TypeDialog(
  props: SectionProps & {
    type: BookingTypeOut | null;
    onSaved(id: string, text: string): void;
    onClose(): void;
  },
) {
  const { t, tag } = useI18n();
  const { library, products } = useClients();
  const { data, workspace } = props;
  const [ask, question] = useAsk();
  // Gone from the list meanwhile, it is still the type this is about: saving says that it is gone.
  const known = useRef(props.type);
  if (props.type) known.current = props.type;
  const type = known.current;
  // The type's requests that wait, when it needs approval: they stay waiting if that's turned off.
  const asked = type?.approval === 'required' ? type.id : null;
  const waiting = useApi(
    (signal) =>
      asked
        ? countWaiting(library, workspace, (item) => item.booking_type_id === asked, signal)
        : Promise.resolve(null),
    [library, workspace, asked],
  );
  const count = waiting.loading ? null : (waiting.data ?? null);

  const add = async (form: FormData) => {
    const allowance = countsTyped(form, data, null);
    const made = await unwrap(
      products.POST('/v1/plugins/products/leave/types', {
        body: {
          name: String(form.get('name') ?? '').trim(),
          allowance,
          approval: on(form, 'approval'),
          half_days: on(form, 'half_days'),
          private: on(form, 'private'),
        },
      }),
    );
    props.onSaved(made.id, t('app.admin.saved'));
  };

  /** What the change does; stored when that is what the reader `agreed` to. */
  const countAgainst = (id: string, body: CountsAgainst, agreed: CountsAgainstOut | null) =>
    unwrap(
      products.PUT('/v1/plugins/products/leave/types/{booking_type_id}/allowance', {
        params: { path: { booking_type_id: id }, query: agreed ? {} : { dry_run: true } },
        body: { ...body, delete_unused: false, expect: agreed?.expect ?? null },
      }),
    );

  /** What the change does, once the reader agreed to it; null when they don't. `again`: it did something else before. */
  const agreed = async (before: BookingTypeOut, allowance: CountsAgainst, again: boolean) => {
    const does = await countAgainst(before.id, allowance, null);
    if (!matters(does)) return does;
    const yes = await ask({
      title: t('app.leave.settings.countsTitle', { name: before.name }),
      text: [...(again ? [t('app.leave.settings.countsChanged')] : []), ...whatItDoes(does, t, tag)],
      confirm: t('app.leave.settings.countsConfirm'),
    });
    return yes ? does : null;
  };

  /** Stores what the type counts against as the reader agreed to it, asking again as often as that changed meanwhile. */
  const countAsAgreed = async (before: BookingTypeOut, allowance: CountsAgainst, first: CountsAgainstOut) => {
    for (let does: CountsAgainstOut | null = first; does; does = await agreed(before, allowance, true)) {
      try {
        await countAgainst(before.id, allowance, does);
        return true;
      } catch (error) {
        if (problemOf(error).problem.code !== CHANGED) throw error;
      }
    }
    return false;
  };

  const save = async (before: BookingTypeOut, form: FormData) => {
    try {
      return await store(before, form);
    } catch (error) {
      throw String(form.get('name') ?? '').trim() === before.name ? takenAtCounts(error) : error;
    }
  };

  const store = async (before: BookingTypeOut, form: FormData) => {
    const changes = typeChanges(form, before, data.types, t);
    const allowance = countsTyped(form, data, before);
    const does = allowance && (await agreed(before, allowance, false));
    if (allowance && !does) return false;
    if (Object.keys(changes).length > 0) await patchType(library, before, changes);
    const own = namedAfter(data, before);
    try {
      if (allowance && does) {
        if (!(await countAsAgreed(before, allowance, does))) {
          props.reload(); // the rest is stored
          return false;
        }
      } else if (own && changes.name) {
        // The server renames it too, a moment later than the page reads it again.
        await unwrap(
          library.PATCH('/v1/quotas/{quota_id}', {
            params: { path: { quota_id: own.id } },
            body: { name: changes.name },
          }),
        );
      }
    } catch (error) {
      props.reload(); // the rest is stored
      throw error;
    }
    const left = changes.approval === 'none' ? count : null;
    props.onSaved(before.id, left ? t('app.leave.settings.savedWaiting', { count: left }) : t('app.admin.saved'));
  };

  return (
    <>
      <FormDialog
        title={type ? t('app.leave.settings.editType', { name: type.name }) : t('app.leave.settings.add')}
        submit={t(type ? 'app.save' : 'app.leave.settings.addButton')}
        onSubmit={(form) => (type ? save(type, form) : add(form))}
        onClose={props.onClose}
        codeFields={NAME_TAKEN}
        notes={{ forbidden: t('app.leave.settings.privateRefused') }}
      >
        <Field
          name="name"
          label={t('app.leave.settings.name')}
          defaultValue={type?.name ?? ''}
          required
          maxLength={200}
        />
        {type && (
          <Field
            name="color"
            type="color"
            label={t('app.leave.settings.color')}
            defaultValue={type.color.toLowerCase()}
          />
        )}
        <Switches type={type} waiting={count} />
        <CountsField data={data} type={type} />
      </FormDialog>
      {question}
    </>
  );
}

const patchType = (library: ApiClient, type: BookingTypeOut, body: BookingTypePatch) =>
  unwrap(
    library.PATCH('/v1/booking-types/{booking_type_id}', { params: { path: { booking_type_id: type.id } }, body }),
  );

export function TypesSection(props: SectionProps) {
  const { t, tag, translator } = useI18n();
  const { library } = useClients();
  const { data, reload } = props;
  const status = useStatus();
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [refusal, setRefusal] = useState<{ id: string; problem: Problem } | null>(null);
  const focusRow = useFocusRow(data, status.line);
  const alert = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (refusal) alert.current?.focus();
  }, [refusal]);

  const start = (id: string | 'new' | null) => {
    setRefusal(null);
    status.say(null);
    setEditing(id);
  };
  const archive = async (type: BookingTypeOut) => {
    start(null);
    try {
      await patchType(library, type, { archived: !type.archived });
      status.say(t('app.admin.saved'));
      reload();
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal({ id: type.id, problem: found.problem });
    }
  };

  const facts = (type: BookingTypeOut) => {
    const fact = (holds: boolean | undefined, name: string) => (holds ? t(`app.leave.settings.fact.${name}`) : null);
    return [
      fact(type.archived, 'archived'),
      fact(type.approval === 'required', 'approval'),
      countsFact(data, type, t, tag),
      fact(type.granularity === 'half_day', 'half'),
      fact(type.privacy === 'private', 'private'),
      fact(type.privacy === 'private' && type.approval === 'required', 'onlyHr'),
    ]
      .filter((text) => text !== null)
      .join(' · ');
  };

  return (
    <Section title={t('app.leave.settings.types')} status={status}>
      <Rows>
        {data.types.map((type) => (
          <li key={type.id} data-row={type.id}>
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
            <RowActions>
              <Button aria-label={t('app.leave.settings.editType', { name: type.name })} onClick={() => start(type.id)}>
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
          </li>
        ))}
      </Rows>
      <Box sx={{ mt: 2 }}>
        <Button startIcon={<AddOutlined />} onClick={() => start('new')}>
          {t('app.leave.settings.add')}
        </Button>
      </Box>
      {editing && (
        <TypeDialog
          {...props}
          type={data.types.find((type) => type.id === editing) ?? null}
          onSaved={(id, text) => {
            status.say(text);
            reload();
            focusRow(id);
          }}
          onClose={() => setEditing(null)}
        />
      )}
    </Section>
  );
}
