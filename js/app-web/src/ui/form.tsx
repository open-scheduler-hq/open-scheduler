/**
 * A form that sends through the API (Global Constraints): while it's sent, its button waits; a refusal's texts go to
 * their fields (`aria-invalid`, `aria-describedby`) and the rest to a summary; the focus moves to the first invalid
 * field, else to the summary.
 */
import type { Problem } from '@open-scheduler/core';
import { createContext, type FormEvent, type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { fieldErrors, problemOf } from '../api/problems';
import { useI18n } from '../i18n/provider';

interface FormState {
  errors: Record<string, string>;
  busy: boolean;
}

const FormContext = createContext<FormState>({ errors: {}, busy: false });

export function useFormState(): FormState {
  return useContext(FormContext);
}

export function Form(props: {
  /** Sends the form; a thrown `ApiProblem` (or anything) is shown. */
  onSubmit(data: FormData): Promise<void>;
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
}) {
  const { translator } = useI18n();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [summary, setSummary] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);

  // `round` counts the refusals: each moves the focus.
  useEffect(() => {
    if (round === 0) return;
    const invalid = form.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    (invalid ?? summaryRef.current)?.focus();
  }, [round]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setErrors({});
    setSummary(null);
    try {
      await props.onSubmit(data);
    } catch (error) {
      const found = problemOf(error);
      if (found.handled) return;
      const named = found.problem.errors?.length ? undefined : props.codeFields?.[found.problem.code];
      const field = (typeof named === 'string' ? [named] : (named ?? [])).find((name) =>
        form.current?.elements.namedItem(name),
      );
      const texts = field
        ? { fields: { [field]: translator.formatProblem(found.problem) }, summary: null }
        : fieldErrors(found.problem, translator);
      setErrors(texts.fields);
      setSummary(texts.summary);
      props.onProblem?.(found.problem);
      setRound((value) => value + 1);
    } finally {
      setBusy(false);
    }
  }

  return (
    <FormContext.Provider value={{ errors, busy }}>
      <form ref={form} className={props.className ?? 'form'} onSubmit={submit} noValidate>
        {summary && (
          <div ref={summaryRef} className="form-summary" role="alert" tabIndex={-1}>
            {summary.split('\n').map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        )}
        {props.children}
        <div className="form-actions">
          <button type="submit" className="button primary" disabled={busy} aria-busy={busy || undefined}>
            {props.submit}
          </button>
          {props.actions}
        </div>
      </form>
    </FormContext.Provider>
  );
}
