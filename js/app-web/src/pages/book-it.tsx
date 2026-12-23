/**
 * "Describe it" on a workspace's page (M9 spec §4): a sentence becomes a draft the booking
 * form opens, or the AI's question with its choices. The form's own check, as it opens, shows what the rules say. A
 * status line, there from the start, says "Working…" while the AI works and then its question; a draft clears the
 * field only when it still holds what was sent (text typed meanwhile stays).
 */
import type { Problem } from '@open-scheduler/core';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import type { AiProposeOut } from '../api/types';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';

const MAX_TEXT = 2000;

/** The text with a choice's answer after it, the original trimmed so the whole stays within the limit (decision 8). */
export function withChoice(original: string, choice: string): string {
  const room = MAX_TEXT - choice.length - 1;
  return `${original.slice(0, Math.max(0, room))}\n${choice}`.slice(0, MAX_TEXT);
}

type Translate = (code: string, params?: Record<string, unknown>) => string;

function parts(iso: string, zone: string): { day: string; minutes: number } {
  const shown = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(iso));
  const get = (type: string) => shown.find((part) => part.type === type)?.value ?? '00';
  return {
    day: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

function dayName(day: string, tag: string): string {
  return new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(
    new Date(`${day}T00:00Z`),
  );
}

function previous(day: string): string {
  return new Date(Date.parse(`${day}T00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

/**
 * The line above the form: whole days and halves in the workspace's zone, the end as the last day; times in the
 * person's zone; "repeats" for a rule.
 */
export function draftLine(
  answer: Pick<AiProposeOut, 'draft' | 'labels'>,
  t: Translate,
  tag: string,
  workspaceZone: string,
  shownZone: string,
) {
  const { draft, labels } = answer;
  if (!draft || !labels) return '';
  const who = Object.values(labels.resources).join(', ') || t('app.bookIt.nobody');
  let when: string;
  if (labels.granularity === 'day' || labels.granularity === 'half_day') {
    const start = parts(draft.start, workspaceZone);
    const end = parts(draft.end, workspaceZone);
    const last = end.minutes === 0 ? previous(end.day) : end.day;
    const afternoon = start.minutes > 0 ? `, ${t('app.bookIt.afternoon')}` : '';
    const morning = end.minutes > 0 ? `, ${t('app.bookIt.morning')}` : '';
    if (start.day !== last) when = `${dayName(start.day, tag)}${afternoon} – ${dayName(last, tag)}${morning}`;
    else when = dayName(start.day, tag) + (afternoon || morning);
  } else {
    const time = new Intl.DateTimeFormat(tag, { hour: '2-digit', minute: '2-digit', timeZone: shownZone });
    const start = parts(draft.start, shownZone);
    const end = parts(draft.end, shownZone);
    const from = time.format(new Date(draft.start));
    const to = time.format(new Date(draft.end));
    when =
      start.day === end.day
        ? `${dayName(start.day, tag)}, ${from}–${to}`
        : `${dayName(start.day, tag)} ${from} – ${dayName(end.day, tag)} ${to}`;
  }
  const line = t('app.bookIt.line', { type: labels.booking_type, who, when });
  return draft.rule ? `${line}, ${t('app.bookIt.repeats')}` : line;
}

export function BookIt(props: {
  workspace: string;
  /** The field's label and its example, when a page says them its own way (Find & book); the defaults otherwise. */
  label?: string;
  placeholder?: string;
  /**
   * A page's own sentence for a reason the server gives a draft it can't make (`ai.booking_unclear`'s `reason`), said
   * instead of the server's; undefined keeps the server's (Find & book's item the person can't book).
   */
  unclear?(reason: string): string | undefined;
  onDraft(answer: AiProposeOut): void;
}) {
  const { t, tag, translator } = useI18n();
  const { ai } = useClients();
  const id = useId();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [notice, setNotice] = useState<Problem | string | null>(null);
  // `original`: everything said so far; `typed`: the field's text it started from.
  const [asked, setAsked] = useState<{ original: string; typed: string; answer: AiProposeOut } | null>(null);
  // The latest props for an answer that comes late, and whether this field is still shown.
  const latest = useRef(props);
  latest.current = props;
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  /** Sends `said`, which came from `typed` (the field's text then); a draft clears the field if it still holds it. */
  const send = async (said: string, typed: string) => {
    setBusy(true);
    setNotice(null);
    try {
      const answer = await unwrap(
        ai.POST('/v1/plugins/ai/bookings/propose', {
          body: { workspace_id: props.workspace, text: said, locale: tag },
        }),
      );
      if (!live.current) return;
      if (answer.draft) {
        setAsked(null);
        setText((now) => (now.trim() === typed ? '' : now));
        latest.current.onDraft(answer);
      } else {
        setAsked({ original: said, typed, answer }); // a further choice adds to everything said so far
      }
    } catch (error) {
      if (!live.current) return;
      const found = problemOf(error);
      const reason = found.problem.params?.reason;
      const own = typeof reason === 'string' ? latest.current.unclear?.(reason) : undefined;
      const sentence = own ?? found.problem.params?.text;
      if (found.problem.code === 'ai.not_configured') setHidden(true);
      // The page's sentence for the server's reason, else the server's, in the person's language.
      else if (found.problem.code === 'ai.booking_unclear' && typeof sentence === 'string') setNotice(sentence);
      else if (!found.handled) setNotice(found.problem);
    } finally {
      if (live.current) setBusy(false);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const said = text.trim();
    if (said) void send(said, said);
  };

  if (hidden) return null;
  return (
    <div className="book-it">
      <form className="book-it-form" onSubmit={submit}>
        <label htmlFor={id}>{props.label ?? t('app.bookIt.label')}</label>
        <input
          id={id}
          type="text"
          value={text}
          maxLength={MAX_TEXT}
          placeholder={props.placeholder ?? t('app.bookIt.placeholder')}
          onChange={(event) => setText(event.target.value)}
        />
        <button type="submit" className="button" disabled={busy || !text.trim()}>
          {t('app.bookIt.go')}
        </button>
      </form>
      <p className="book-it-status" role="status">
        {busy ? t('app.bookIt.working') : (asked?.answer.question ?? '')}
      </p>
      {notice && <p role="alert">{typeof notice === 'string' ? notice : translator.formatProblem(notice)}</p>}
      {asked && (
        <div className="book-it-question">
          {asked.answer.choices.map((choice, index) => (
            <button
              // biome-ignore lint/suspicious/noArrayIndexKey: choices may share a label; they never move
              key={index}
              type="button"
              className="button"
              disabled={busy}
              onClick={() => void send(withChoice(asked.original, choice.text), asked.typed)}
            >
              {choice.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
