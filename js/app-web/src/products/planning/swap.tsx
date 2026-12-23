/**
 * Swap in a person (M10 spec §7.1): a planner moves an open role's allocations in a period, open at the end if they
 * like, to a person of the plan. As the choice changes, the server's dry run says in sentences what would move, what
 * is cut at the period's edges, what stays with the open role and why (an archived project's allocations stay too),
 * and what the checks warn of; Swap sends it, and the server decides again, so a refusal of the dry run doesn't lock
 * the button. The days are the plan's: the period starts today there (left empty, the server starts it today too),
 * and its last day goes out as the day after it (`to` isn't included). The checks' times are shown in the plan's
 * zone, never the browser's.
 */
import type { Problem, Translator } from '@open-scheduler/core';
import { useEffect, useState } from 'react';
import { formProblem } from '../../admin/refusal';
import { nextDay, todayIn } from '../../admin/zoned';
import { problemOf, unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import { useI18n, WordsProvider } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { Dialog } from '../../ui/dialog';
import { Field, SelectField } from '../../ui/field';
import { Form } from '../../ui/form';
import { type PlanningData, type PlanningRole, type PlanRow, usePlanPeople } from './data';
import { planningWords } from './words';

export type SwapIn = components['schemas']['SwapIn'];
export type SwapOut = components['schemas']['SwapOut'];
type LeftReason = components['schemas']['SwapLeftOut']['reason'];

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const REST_MS = 400;
const REASONS: readonly LeftReason[] = ['series_outside', 'started', 'archived', 'already_on'];

/**
 * A swap to `person` of the days `from` to `last` (`YYYY-MM-DD` in the plan's zone; `from` empty: from today, `last`
 * empty: open at the end), as the server takes it; null without a person.
 */
export function swapBody(person: string, from: string, last: string): SwapIn | null {
  if (!person) return null;
  return {
    person_id: person,
    ...(DAY.test(from) ? { from } : {}),
    ...(DAY.test(last) ? { to: nextDay(last) } : {}),
  };
}

/** Whether `row` is a person the swap may go to on `today`: not an open role, nor someone who has left. */
export const swappable = (row: PlanRow, today: string) =>
  row.kind === 'person' && (row.activeUntil === null || row.activeUntil >= today);

interface Line {
  text: string;
  tone: 'info' | 'warning' | 'error';
}

/** What a swap's answer says, for `name` (the person): moved, cut, left by why, then the checks' warnings. */
export function swapLines(answer: SwapOut, name: string, t: Translator['t']): Line[] {
  const lines: Line[] = [];
  if (answer.moved.length + answer.split.length + answer.left.length === 0) {
    lines.push({ text: t('app.planning.swap.nothing'), tone: 'info' });
  }
  if (answer.moved.length > 0) {
    lines.push({ text: t('app.planning.swap.moved', { count: answer.moved.length, name }), tone: 'info' });
  }
  if (answer.split.length > 0) {
    lines.push({ text: t('app.planning.swap.split', { count: answer.split.length, name }), tone: 'info' });
  }
  for (const reason of REASONS) {
    const count = answer.left.filter((item) => item.reason === reason).length;
    if (count > 0) lines.push({ text: t(`app.planning.swap.left.${reason}`, { count, name }), tone: 'info' });
  }
  for (const warning of answer.warnings) lines.push({ text: t(warning.code, warning.params), tone: 'warning' });
  return lines;
}

/** What a page says once a swap is done: who took over how many, and how many stay with the open role. */
export function swappedText(answer: SwapOut, name: string, role: string, t: Translator['t']): string {
  const done = t('app.planning.swap.done', { count: answer.moved.length + answer.split.length, name, role });
  const left = answer.left.length;
  return left > 0 ? `${done} ${t('app.planning.swap.doneLeft', { count: left })}` : done;
}

interface Check {
  checking: boolean;
  answer: SwapOut | null;
  problem: Problem | null;
}

const NOTHING: Check = { checking: false, answer: null, problem: null };

/** The dry run of the swap `body` of `role` once the form rests (`body` null: nothing to check); late answers drop. */
function useSwapCheck(role: string, body: SwapIn | null): Check {
  const { products } = useClients();
  const [found, setFound] = useState<{ of: string; person: string } & Check>({ of: '', person: '', ...NOTHING });
  const asked = body === null ? null : JSON.stringify(body);
  const person = body?.person_id ?? '';
  useEffect(() => {
    if (asked === null) {
      setFound({ of: '', person: '', ...NOTHING });
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      unwrap(
        products.POST('/v1/plugins/products/planning/roles/{role_id}/swap', {
          params: { path: { role_id: role } },
          body: { ...(JSON.parse(asked) as SwapIn), dry_run: true },
          signal,
        }),
      ).then(
        (answer) => {
          if (!signal.aborted) setFound({ of: asked, person, checking: false, answer, problem: null });
        },
        (error: unknown) => {
          if (signal.aborted) return;
          const problem = problemOf(error);
          if (problem.handled) return;
          setFound({ of: asked, person, checking: false, answer: null, problem: problem.problem });
        },
      );
    }, REST_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [products, role, asked, person]);
  if (asked === null) return NOTHING;
  // Until the newest answer is there, the person's last one stays, marked as being checked: the lines don't jump.
  // Another person's isn't theirs.
  return found.of === asked ? found : { ...(found.person === person ? found : NOTHING), checking: true };
}

export interface SwapProps {
  data: PlanningData;
  role: PlanningRole;
  onClose(): void;
  /** Done: the server's answer, and the name of the person who took over. */
  onSwapped(answer: SwapOut, name: string): void;
}

/** Its texts say Planning's words, and its times are the plan's zone's (a dry run's "over 100% from …"). */
export function SwapDialog(props: SwapProps) {
  const { language } = useI18n();
  return (
    <WordsProvider messages={planningWords(language)} timeZone={props.data.zone}>
      <SwapForm {...props} />
    </WordsProvider>
  );
}

function SwapForm(props: SwapProps) {
  const { t, translator } = useI18n();
  const { products } = useClients();
  const { data, role } = props;
  const people = usePlanPeople(data);
  const [today] = useState(() => todayIn(data.zone));
  const [personId, setPersonId] = useState('');
  const [from, setFrom] = useState(today);
  const [last, setLast] = useState('');
  const current = (people.data ?? []).filter((row) => swappable(row, today));
  const person = current.find((row) => row.id === personId) ?? null;
  const body = swapBody(person ? person.id : '', from, last);
  const check = useSwapCheck(role.id, body);

  async function submit() {
    if (!body || !person) throw formProblem([{ path: ['person_id'], code: 'app.planning.swap.personNeeded' }]);
    const answer = await unwrap(
      products.POST('/v1/plugins/products/planning/roles/{role_id}/swap', {
        params: { path: { role_id: role.id } },
        body,
      }),
    );
    props.onSwapped(answer, person.name);
  }

  return (
    <Dialog title={t('app.planning.swap.title', { name: role.name })} onClose={props.onClose} className="planning-swap">
      <Form
        onSubmit={submit}
        submit={t('app.planning.swap.submit')}
        actions={
          <button type="button" className="button" onClick={props.onClose}>
            {t('app.cancel')}
          </button>
        }
      >
        <p>{t('app.planning.swap.intro', { name: role.name })}</p>
        {people.problem && (
          <p className="field-error" role="alert">
            {translator.formatProblem(people.problem)}
          </p>
        )}
        <SelectField
          name="person_id"
          label={t('app.planning.shared.person')}
          value={person ? personId : ''}
          onChange={(event) => setPersonId(event.target.value)}
          options={[
            { value: '', label: t('app.planning.swap.choose') },
            ...current.map((row) => ({ value: row.id, label: row.name, ...(row.team ? { group: row.team } : {}) })),
          ]}
        />
        <div className="planning-swap-period">
          <Field
            name="from"
            type="date"
            label={t('app.planning.swap.from')}
            hint={t('app.planning.swap.fromHint')}
            value={from}
            onChange={(event) => setFrom(event.target.value)}
          />
          <Field
            name="to"
            type="date"
            label={t('app.planning.swap.last')}
            hint={t('app.planning.swap.lastHint')}
            value={last}
            min={from || undefined}
            onChange={(event) => setLast(event.target.value)}
          />
        </div>
        <p className="field-hint">{t('app.planning.shared.zone', { zone: data.zone })}</p>
        <SwapLines check={check} name={person?.name ?? ''} />
      </Form>
    </Dialog>
  );
}

/** What the dry run says, or why it would be refused; "Checking…" only until a person's first answer. */
function SwapLines(props: { check: Check; name: string }) {
  const { t, translator } = useI18n();
  const { answer, problem, checking } = props.check;
  const lines = answer ? swapLines(answer, props.name, t) : [];
  if (problem) {
    for (const text of translator.formatProblem(problem).split('\n')) lines.push({ text, tone: 'error' });
  }
  return (
    <div className="planning-swap-check" role="status" aria-busy={checking || undefined}>
      {checking && lines.length === 0 && <p className="field-hint">{t('app.planning.swap.checking')}</p>}
      {lines.map((line, index) => (
        // A text may come twice (two warnings alike): its place keeps it apart.
        // biome-ignore lint/suspicious/noArrayIndexKey: the lines are drawn anew with each answer.
        <p key={`${index}-${line.text}`} className={`planning-swap-line planning-swap-${line.tone}`}>
          {line.text}
        </p>
      ))}
    </div>
  );
}
