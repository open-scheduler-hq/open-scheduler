/**
 * A plan's own fields, statuses and words (M12 spec §4.4), for its managers: three parts of one dialog over the plan,
 * saved together, as one change that one undo takes back. What is sent are the parts that differ from those the reader
 * began with. Before a task loses a value or its status, the server says how many would, and the reader is asked; so
 * they are before a status that counts as something else moves the progress of its tasks. When somebody else was faster,
 * what was typed stays, and theirs is read only when the reader wants it; also where the refusal came late, after the
 * connection was gone.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import { editorFor, type Problem } from '@open-scheduler/core';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { FieldDefsEditor, useFieldTypes } from '../../admin/field-defs';
import { formProblem } from '../../admin/refusal';
import { ApiProblem, unwrap } from '../../api/problems';
import { usePlugins } from '../../plugins/load';
import { useClients } from '../../session/session';
import { Swatch } from '../../ui/coloured';
import { Field, SelectField } from '../../ui/field';
import { FormDialog } from '../../ui/form-dialog';
import { Hint } from '../../ui/hint';
import { Notice } from '../../ui/notice';
import { ONE_PLAN, type OpenPlan, type Settings, type SettingsLoss, type SettingsPatch, type Task } from './data';
import { type Late, TakeLate } from './late';
import type { NotSaved, PlanStore, Result } from './plan-store';
import {
  differing,
  mayLose,
  moved,
  PARTS,
  type Part,
  patchOf,
  recounted,
  statusesOf,
  statusFaults,
  TOTAL_KINDS,
} from './settings-form';
import { StatusesEditor } from './statuses-editor';
import { Kept, orKept, WRAPS } from './task-dialog';
import { ourWord, percent, TERMS, type Words } from './words';

/** Somebody changed the settings after the revision the reader began with. */
const STALE = 'products.gantt_plan_stale';

/** The status that each one which goes is replaced by; null: the reader would rather not save. */
type Instead = Record<string, string> | null;

interface Asking {
  patch: SettingsPatch;
  loss: SettingsLoss;
  tasks: readonly Task[];
  answer(instead: Instead): void;
}

const NO_LOSS: SettingsLoss = { fields: {}, statuses: {} };

/** What refuses a part of the body stands in the part of the dialog that has it. */
const PART_OF: Readonly<Record<string, Part>> = {
  fields: 'fields',
  totals: 'fields',
  statuses: 'statuses',
  replace_statuses: 'statuses',
  words: 'words',
};

/** The first part that `problem` has something to say of. */
function partOf(problem: Problem): Part | undefined {
  if (problem.code === 'products.gantt_status_used') return 'statuses';
  const named = new Set((problem.errors ?? []).flatMap(({ path }) => path.map((step) => PART_OF[String(step)])));
  return PARTS.find((part) => named.has(part));
}

/** A total is chosen beside its field: what is wrong with it is said there. */
function atField(problem: Problem, fields: Settings['fields']): ApiProblem {
  const errors = problem.errors?.map((error) => {
    const at = error.path.indexOf('totals');
    const n = at < 0 ? -1 : fields.findIndex((field) => field.key === error.path[at + 1]);
    return n < 0 ? error : { ...error, path: ['fields', String(n), 'total'] };
  });
  return new ApiProblem({ ...problem, ...(errors && { errors }) });
}

export function PlanSettingsDialog(props: {
  store: PlanStore;
  /** As it is now: what others change comes in here, and not into the fields. */
  plan: OpenPlan;
  revision: number;
  words: Words;
  onClose(): void;
  onSaved(sentence: string): void;
  /** They were refused after the dialog had been closed: without a connection it needn't wait. */
  onLate(name: string, result: NotSaved): void;
}) {
  const { store, plan, revision, words } = props;
  const { t, tag } = words;
  const { products } = useClients();
  const { org = '' } = useParams();
  const { registry } = usePlugins(org);
  // A type without an editor would stand in a task's dialog as JSON. The server refuses those that it knows itself.
  const types = useFieldTypes().types.filter(({ value, group }) => !group || editorFor(registry, value));
  const id = useId();
  const [part, setPart] = useState<Part>('fields');
  const [begun, setBegun] = useState({ settings: plan.settings as Settings, revision });
  /** How often each part was read again: then it starts anew. */
  const [round, setRound] = useState<Readonly<Record<Part, number>>>({ fields: 0, statuses: 0, words: 0 });
  const [stale, setStale] = useState(false);
  const [again, setAgain] = useState(false);
  const [asking, setAsking] = useState<Asking | null>(null);
  /** Sent and not yet answered: only to read meanwhile, as what is typed then would be in no request. */
  const [kept, setKept] = useState(false);
  /** What refused them once the connection was back. */
  const [late, setLate] = useState<Late | null>(null);
  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  const title = t('app.gantt.settings.title');
  const theirs = stale && revision > begun.revision ? differing(begun.settings, plan.settings) : [];

  const ask = (patch: SettingsPatch, loss: SettingsLoss, tasks: readonly Task[]) =>
    new Promise<Instead>((resolve) => {
      const answer = (instead: Instead) => {
        setAsking(null);
        resolve(instead);
      };
      setAsking({ patch, loss, tasks, answer });
    });

  const outdated = () => {
    setStale(true);
    setAgain(false);
    store.check();
    return false;
  };

  const answered = (result: Result, fields: Settings['fields']) => {
    if (result.ok) {
      props.onSaved(t('app.gantt.settings.saved'));
      return undefined;
    }
    if (result.problem?.code === STALE) return outdated();
    if (result.problem) throw atField(result.problem, fields);
    return undefined;
  };

  const submit = async (form: FormData) => {
    if (late) {
      setLate(null);
      return late();
    }
    const faults = statusFaults(statusesOf(form));
    if (faults.length > 0) throw formProblem(faults);
    const patch = patchOf(form, begun.settings);
    if (!patch) {
      props.onSaved(t('app.admin.unchanged'));
      return undefined;
    }
    const body: SettingsPatch = { ...patch, revision: begun.revision };
    const fields = patch.fields ?? begun.settings.fields;
    const { tasks } = store.state;
    try {
      const params = { path: { plan_id: plan.id }, query: { dry_run: true } };
      const loss = mayLose(begun.settings, patch)
        ? ((await unwrap(products.PATCH(`${ONE_PLAN}/settings`, { params, body }))) as SettingsLoss)
        : NO_LOSS;
      const gone = begun.settings.fields.some((field) => !fields.some((each) => each.key === field.key));
      const lost = [...Object.values(loss.fields), ...Object.values(loss.statuses)].some((count) => count > 0);
      if (gone || lost || recounted(begun.settings, patch, tasks).length > 0) {
        const instead = await ask(patch, loss, tasks);
        if (!instead) return false;
        if (Object.keys(instead).length > 0) body.replace_statuses = instead;
      }
    } catch (error) {
      if (!(error instanceof ApiProblem) || error.handled) throw error;
      if (error.problem.code === STALE) return outdated();
      throw atField(error.problem, fields);
    }
    const result = await orKept(store, store.settings(body), (later) => {
      if (!open.current) {
        if (!later.ok) props.onLate(title, later);
      } else if (later.ok) {
        answered(later, fields);
        props.onClose();
      } else {
        setKept(false);
        setLate(() => () => answered(later, fields));
      }
    });
    if (result !== 'kept') return answered(result, fields);
    setKept(true);
    return 'stay';
  };

  const readAgain = () => {
    setRound(
      Object.fromEntries(PARTS.map((each) => [each, round[each] + Number(theirs.includes(each))])) as typeof round,
    );
    setBegun({ settings: plan.settings, revision });
    setStale(false);
    setAgain(true);
  };

  const { settings } = begun;
  const parts: Record<Part, ReactNode> = {
    fields: (
      <>
        <Hint>{t('app.gantt.settings.fields.about')}</Hint>
        <FieldDefsEditor
          name="fields"
          legend={t('app.gantt.settings.fields')}
          defaultValue={settings.fields}
          types={types}
          disabled={kept}
          plain={{
            multipleHint: t('app.gantt.settings.fields.multiple'),
            keyHint: t('app.gantt.settings.fields.key'),
            beside: ({ at, type, def }) =>
              type === 'number' && (
                <SelectField
                  name={`${at}.total`}
                  label={t('app.gantt.total')}
                  hint={t('app.gantt.total.hint')}
                  defaultValue={(def && settings.totals[def.key]) ?? ''}
                  disabled={kept}
                  options={[
                    { value: '', label: t('app.gantt.total.kind.none') },
                    ...TOTAL_KINDS.map((kind) => ({ value: kind, label: t(`app.gantt.total.kind.${kind}`) })),
                  ]}
                />
              ),
          }}
        />
      </>
    ),
    statuses: (
      <StatusesEditor
        legend={t('app.gantt.settings.statuses')}
        hint={t('app.gantt.settings.statuses.about')}
        defaultValue={settings.statuses}
        disabled={kept}
      />
    ),
    words: (
      <>
        <Hint>{t('app.gantt.settings.words.about')}</Hint>
        <Box sx={{ display: 'grid', gridTemplateColumns: { sm: '1fr 1fr' }, gap: 2 }}>
          {TERMS.map((term) => (
            <Field
              key={term}
              name={`words.${term}`}
              label={t('app.gantt.settings.words.for', { word: ourWord(t, term) })}
              placeholder={ourWord(t, term)}
              defaultValue={settings.words[term] ?? ''}
              disabled={kept}
              autoComplete="off"
              maxLength={60}
            />
          ))}
        </Box>
      </>
    ),
  };

  return (
    <>
      <FormDialog
        title={title}
        maxWidth="md"
        onClose={props.onClose}
        onSubmit={submit}
        submit={kept ? null : t('app.save')}
        codeFields={{ 'products.gantt_status_used': 'statuses' }}
        onProblem={(problem) => {
          const named = partOf(problem);
          if (named) setPart(named);
        }}
      >
        {kept && <Kept />}
        <TakeLate late={late} />
        {stale && (
          <Notice
            kind="error"
            action={
              <Button size="small" variant="text" disabled={kept || revision <= begun.revision} onClick={readAgain}>
                {t('app.gantt.settings.readAgain')}
              </Button>
            }
          >
            <p>{t('app.gantt.settings.stale')}</p>
            {theirs.length > 0 && (
              <p>
                {t('app.gantt.settings.stale.parts', {
                  parts: new Intl.ListFormat(tag).format(theirs.map((each) => t(`app.gantt.settings.${each}`))),
                })}
              </p>
            )}
          </Notice>
        )}
        {again && (
          <Notice kind="info" role="status">
            {t('app.gantt.settings.readAgain.done')}
          </Notice>
        )}
        <Tabs
          value={part}
          onChange={(_, to: Part) => setPart(to)}
          selectionFollowsFocus
          aria-label={t('app.gantt.settings.parts')}
          sx={{ borderBottom: 1, borderColor: 'divider', minHeight: 0 }}
        >
          {PARTS.map((each) => (
            <Tab
              key={each}
              value={each}
              id={`${id}-tab-${each}`}
              aria-controls={`${id}-${each}`}
              label={t(`app.gantt.settings.${each}`)}
            />
          ))}
        </Tabs>
        {/* All of them, whichever shows: they are one form, and what was typed in one stays while another is read. */}
        {PARTS.map((each) => (
          <Box
            key={each}
            role="tabpanel"
            id={`${id}-${each}`}
            aria-labelledby={`${id}-tab-${each}`}
            hidden={part !== each}
            sx={{ '&:not([hidden])': { display: 'grid', gap: 2, alignContent: 'start', minHeight: '24rem' } }}
          >
            <Box key={round[each]} sx={{ display: 'contents' }}>
              {parts[each]}
            </Box>
          </Box>
        ))}
      </FormDialog>
      {asking && <Ask {...asking} begun={settings} words={words} />}
    </>
  );
}

/**
 * What goes, how many tasks lose by it, which status takes the place of one that goes, and how many tasks one that
 * counts as something else moves.
 */
function Ask(props: Asking & { begun: Settings; words: Words }) {
  const { patch, loss, tasks, answer, begun } = props;
  const { t } = props.words;
  const left = patch.statuses ?? begun.statuses;
  const fields = begun.fields.flatMap((field) => {
    const count = loss.fields[field.key] ?? 0;
    const gone = patch.fields != null && !patch.fields.some((each) => each.key === field.key);
    if (!gone && count === 0) return [];
    return [t(`app.gantt.settings.ask.${gone ? 'field' : 'unfit'}`, { field: field.label, count })];
  });
  const moves = recounted(begun, patch, tasks).map(({ status, progress, count }) =>
    t('app.gantt.settings.ask.moved', {
      status: status.name,
      category: t(`app.gantt.status.${status.category}`),
      count,
      progress: percent(props.words, progress),
    }),
  );
  const used = begun.statuses.filter((status) => (loss.statuses[status.key] ?? 0) > 0);
  const [chosen, setChosen] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(
      used.map(({ key, category }) => [key, (left.find((each) => each.category === category) ?? left[0])?.key ?? '']),
    ),
  );
  /** What the one chosen for a status that goes does to its tasks. */
  const then = ({ key, category }: Settings['statuses'][number]) => {
    const now = moved(tasks, key, category, left.find((each) => each.key === chosen[key])?.category);
    return now
      ? t('app.gantt.settings.ask.instead', { count: now.count, progress: percent(props.words, now.progress) })
      : undefined;
  };
  return (
    <FormDialog
      title={t('app.gantt.settings.ask')}
      submit={t('app.gantt.settings.ask.yes')}
      onClose={() => answer(null)}
      onSubmit={async () => {
        answer(chosen);
        return false;
      }}
    >
      {[...fields, ...moves].map((sentence) => (
        <Box key={sentence} component="p" sx={WRAPS}>
          {sentence}
        </Box>
      ))}
      {used.map((status, n) => (
        <SelectField
          key={status.key}
          name={`instead.${n}`}
          label={t('app.gantt.settings.ask.status', { status: status.name, count: loss.statuses[status.key] ?? 0 })}
          hint={then(status)}
          value={chosen[status.key] ?? ''}
          onChange={(to) => setChosen({ ...chosen, [status.key]: to })}
          options={left.map((each) => ({ value: each.key, label: each.name, icon: <Swatch color={each.color} /> }))}
        />
      ))}
      <Hint>{t('app.gantt.settings.ask.undo')}</Hint>
    </FormDialog>
  );
}
