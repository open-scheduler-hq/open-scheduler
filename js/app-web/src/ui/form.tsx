/**
 * A form that sends through the API (Global Constraints): while it's sent, its button waits; a refusal's texts go to
 * their fields (`aria-invalid`, `aria-describedby`) and the rest to a summary; the focus moves to the first invalid
 * field, else to the summary. A field is a control of that name, or an element marked `data-field` with it (a group
 * of controls); a text about `roles.0.role_id` goes to the longest leading part of its path the form shows (`roles`),
 * and one about nothing it shows to the summary, never lost.
 */
import type { Problem, Translator } from '@open-scheduler/core';
import { createContext, type FormEvent, type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { fieldErrors, problemOf } from '../api/problems';
import { useI18n } from '../i18n/provider';

interface FormState {
  errors: Record<string, string>;
  busy: boolean;
}

const FormContext = createContext<FormState>({ errors: {}, busy: false });

/** The fields `form` shows: its controls, by name or id, and the elements marked `data-field`. */
function fieldsShown(form: HTMLFormElement | null): ReadonlySet<string> {
  const names = new Set<string>();
  for (const control of form?.elements ?? []) names.add(control.getAttribute('name') ?? '').add(control.id);
  for (const marked of form?.querySelectorAll('[data-field]') ?? []) names.add(marked.getAttribute('data-field') ?? '');
  names.delete('');
  return names;
}

/** What refused the form, where its texts go: the one field `codeFields` names for it, else those shown then. */
interface Refused {
  problem: Problem;
  field: string | null;
  shown: ReadonlySet<string>;
}

function wordsOf(
  { problem, field, shown }: Refused,
  note: string | undefined,
  translator: Translator,
): { fields: Record<string, string>; summary: string | null } {
  const { fields, summary } = field
    ? { fields: { [field]: translator.formatProblem(problem) }, summary: null }
    : placeErrors(fieldErrors(problem, translator), (name) => shown.has(name));
  return { fields, summary: note ? [summary, note].filter(Boolean).join('\n') : summary };
}

/** The texts of fields the form shows, each at the longest leading part of its name it shows; the rest, the summary. */
export function placeErrors(
  texts: { fields: Record<string, string>; summary: string | null },
  shown: (name: string) => boolean,
): { fields: Record<string, string>; summary: string | null } {
  const fields: Record<string, string> = {};
  const rest = texts.summary ? [texts.summary] : [];
  for (const [name, text] of Object.entries(texts.fields)) {
    const parts = name.split('.');
    let placed: string | null = null;
    for (let length = parts.length; length > 0 && placed === null; length -= 1) {
      const candidate = parts.slice(0, length).join('.');
      if (shown(candidate)) placed = candidate;
    }
    if (placed === null) rest.push(text);
    else fields[placed] = fields[placed] ? `${fields[placed]} ${text}` : text;
  }
  return { fields, summary: rest.length ? rest.join('\n') : null };
}

export function useFormState(): FormState {
  return useContext(FormContext);
}

export function Form(props: {
  /** Sends the form; a thrown `ApiProblem` (or anything) is shown. */
  /** `submitter`: the button that sent the form, for a form with more than one (the event's `submitter`). */
  onSubmit(data: FormData, submitter: HTMLElement | null): Promise<void>;
  submit: string;
  children: ReactNode;
  className?: string;
  /** More buttons beside the submit button. */
  actions?: ReactNode;
  /**
   * Plain problems that are about one field, by code: `{'setup.code_invalid': 'code'}`; a list names the fields it
   * may be, the first one the form shows wins. A field the form doesn't show leaves the text to the summary.
   */
  codeFields?: Readonly<Record<string, string | readonly string[]>>;
  /** Every refusal shown, for a page that adds to it (a link back, a field to show). */
  onProblem?(problem: Problem): void;
  /** A sentence after a refusal's text, by its code (`forbidden` → "You can only give … yourself."). */
  notes?: Readonly<Record<string, string>>;
  /** The form's name, when a page has more than one. */
  label?: string;
  /** Whether its submit button is off (the page disables its fields itself: what the person may not change). */
  disabled?: boolean;
}) {
  const { translator } = useI18n();
  // Put into words as it's drawn: the plugins' texts can come after the refusal.
  const [refused, setRefused] = useState<Refused | null>(null);
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);

  const words = refused && wordsOf(refused, props.notes?.[refused.problem.code], translator);
  const errors = words?.fields ?? {};
  const summary = words?.summary ?? null;

  // `round` counts the refusals: each moves the focus.
  useEffect(() => {
    if (round === 0) return;
    const invalid = form.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    // An editor of several controls (a required yes or no, a choice list) takes no focus itself: its control does.
    const control = invalid?.matches('div:not([tabindex])')
      ? invalid.querySelector<HTMLElement>(':is(input, select, button):not(:disabled)')
      : null;
    (control ?? invalid ?? summaryRef.current)?.focus();
  }, [round]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const submitter = (event.nativeEvent as SubmitEvent).submitter ?? null;
    setBusy(true);
    setRefused(null);
    try {
      await props.onSubmit(data, submitter);
    } catch (error) {
      const found = problemOf(error);
      if (found.handled) return;
      const named = found.problem.errors?.length ? undefined : props.codeFields?.[found.problem.code];
      const shown = fieldsShown(form.current);
      const field = (typeof named === 'string' ? [named] : (named ?? [])).find((name) => shown.has(name));
      setRefused({ problem: found.problem, field: field ?? null, shown });
      props.onProblem?.(found.problem);
      setRound((value) => value + 1);
    } finally {
      setBusy(false);
    }
  }

  return (
    <FormContext.Provider value={{ errors, busy }}>
      <form ref={form} className={props.className ?? 'form'} onSubmit={submit} noValidate aria-label={props.label}>
        {summary && (
          <div ref={summaryRef} className="form-summary" role="alert" tabIndex={-1}>
            {summary.split('\n').map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        )}
        {props.children}
        <div className="form-actions">
          <button
            type="submit"
            className="button primary"
            disabled={busy || props.disabled}
            aria-busy={busy || undefined}
          >
            {props.submit}
          </button>
          {props.actions}
        </div>
      </form>
    </FormContext.Provider>
  );
}
