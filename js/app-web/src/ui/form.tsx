/**
 * A form that sends through the API (Global Constraints): while it's sent, its button waits; a refusal's texts go to
 * their fields (`aria-invalid`, `aria-describedby`) and the rest to a summary; the focus moves to the first invalid
 * field, else to the summary. A field is a control of that name, or an element marked `data-field` with it (a group
 * of controls); a text about `roles.0.role_id` goes to the longest leading part of its path the form shows (`roles`),
 * and one about nothing it shows to the summary, never lost. A field's text goes once the field holds something else.
 */
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import { styled } from '@mui/material/styles';
import type { Problem, Translator } from '@open-scheduler/core';
import {
  createContext,
  type FormEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { fieldErrors, problemOf } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { Actions } from './actions';
import { useEdits } from './edits';
import { firstControl } from './focus';
import { Notice } from './notice';
import { useUnsaved } from './unsaved';

/** What a field finds about itself before the form is sent: false when it holds no value yet, and then says so. */
export type FieldCheck = () => boolean;

interface FormState {
  errors: Record<string, string>;
  busy: boolean;
  /** Asks `check` before each sending; a field that isn't done keeps the form here. Gives back how to stop asking. */
  guard(check: FieldCheck): () => void;
  /** An editor whose value is in no control of the form says that it was changed. */
  edited(): void;
}

const NONE: ReadonlySet<string> = new Set();

const FormContext = createContext<FormState>({
  errors: {},
  busy: false,
  guard: () => () => undefined,
  edited: () => undefined,
});

/**
 * The fields `form` shows: its controls, by name or id, and the elements marked `data-field`. A hidden value is none:
 * a text about it belongs in the summary.
 */
function fieldsShown(form: HTMLFormElement | null): ReadonlySet<string> {
  const names = new Set<string>();
  for (const control of form?.elements ?? []) {
    if (control.getAttribute('type') === 'hidden') continue;
    names.add(control.getAttribute('name') ?? '').add(control.id);
  }
  for (const marked of form?.querySelectorAll('[data-field]') ?? []) names.add(marked.getAttribute('data-field') ?? '');
  names.delete('');
  return names;
}

/** What the field `name` of `form` holds: its controls' values, those of a group marked `data-field` with it too. */
function held(form: HTMLFormElement, name: string): string {
  const mine = [...form.elements].filter(
    (control) =>
      control.getAttribute('name') === name ||
      control.id === name ||
      control.closest(`[data-field="${CSS.escape(name)}"]`) !== null,
  );
  return JSON.stringify(
    mine.map((control) =>
      control instanceof HTMLInputElement && (control.type === 'checkbox' || control.type === 'radio')
        ? control.checked
        : (control as HTMLInputElement).value,
    ),
  );
}

/** What refused the form, where its texts go: the one field `codeFields` names for it, else those shown then. */
interface Refused {
  problem: Problem;
  about: string | undefined;
  field: string | null;
  shown: ReadonlySet<string>;
  /** What each field a text went to held when it was sent; of the others nothing is kept, passwords neither. */
  sent: ReadonlyMap<string, string>;
}

function wordsOf(
  { problem, field, shown }: Omit<Refused, 'sent'>,
  note: string | undefined,
  translator: Translator,
): { fields: Record<string, string>; summary: string | null } {
  if (field) return { fields: { [field]: translator.formatProblem(problem) }, summary: note ?? null };
  const texts = fieldErrors(problem, translator);
  // "Fill this in." says nothing away from its field: there it is named, by its own key (a list's, not its place in it).
  const away = (name: string, text: string) => {
    const key = name.split('.').findLast((part) => !/^\d+$/.test(part));
    return key && texts.missing.has(name) ? translator.t('app.form.missing', { field: key }) : text;
  };
  const { fields, summary } = placeErrors(texts, (name) => shown.has(name), away);
  return { fields, summary: note ? [summary, note].filter(Boolean).join('\n') : summary };
}

/**
 * The texts of fields the form shows, each at the longest leading part of its name it shows, on a line of its own; the
 * rest, the summary, in the words `away` has for them there.
 */
export function placeErrors(
  texts: { fields: Record<string, string>; summary: string | null },
  shown: (name: string) => boolean,
  away: (name: string, text: string) => string = (_, text) => text,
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
    if (placed === null) rest.push(away(name, text));
    else fields[placed] = fields[placed] ? `${fields[placed]}\n${text}` : text;
  }
  return { fields, summary: rest.length ? rest.join('\n') : null };
}

export function useFormState(): FormState {
  return useContext(FormContext);
}

const UNDER_EACH_OTHER = { display: 'grid', gap: 18, '& > p': { margin: 0 } } as const;

/** The fields one under the other, not wider than a line of text is read; in a dialog, as wide as that. */
const FormRoot = styled('form')({
  ...UNDER_EACH_OTHER,
  maxWidth: '28rem',
  '[role="dialog"] &': { maxWidth: 'none' },
});

/** The same in a `frame`: the form is as high as its place, and the fields stand in a part of it. */
const FramedRoot = styled('form')({ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0 });
const Fields = styled('div')(UNDER_EACH_OTHER);

/** What is invalid and can be seen: a control of MUI's keeps a hidden one beside it that says the same. */
const INVALID = '[aria-invalid="true"]:not([aria-hidden="true"])';

export function Form(props: {
  /** Sends the form; a thrown `ApiProblem` (or anything) is shown. */
  /** `submitter`: the button that sent the form, for a form with more than one (the event's `submitter`). */
  onSubmit(data: FormData, submitter: HTMLElement | null): Promise<void>;
  /** The submit button; null while there is nothing to send: it has none then, and Enter sends nothing. */
  submit: string | null;
  /** A form beside the page's main one: its submit button is as quiet as the others. */
  quiet?: boolean;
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
  /** What it is about, when that can change under it (a template chosen in it): a refusal shows for that alone. */
  about?: string;
  /** The form's name, when a page has more than one. */
  label?: string;
  /** Whether its submit button is off (the page disables its fields itself: what the person may not change). */
  disabled?: boolean;
  /** The reader changed something: typed, chose, added or took away a row (edits.ts). */
  onEdit?(): void;
  /** Where its fields and its row of buttons stand, when that isn't one under the other (form-dialog.tsx). */
  frame?(fields: ReactNode, buttons: ReactNode): ReactNode;
}) {
  const { translator } = useI18n();
  // Put into words as it's drawn: the plugins' texts can come after the refusal.
  const [refused, setRefused] = useState<Refused | null>(null);
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);

  const words =
    refused && refused.about === props.about ? wordsOf(refused, props.notes?.[refused.problem.code], translator) : null;
  /** The fields that hold something else since the refusal: what was said of them is no longer about them. */
  const [changed, setChanged] = useState<ReadonlySet<string>>(NONE);
  const errors = Object.fromEntries(Object.entries(words?.fields ?? {}).filter(([name]) => !changed.has(name)));
  const summary = words?.summary ?? null;

  // Each field's own question before the form is sent (a day that is half typed).
  const checks = useRef(new Set<FieldCheck>());
  const guard = useCallback((check: FieldCheck) => {
    checks.current.add(check);
    return () => {
      checks.current.delete(check);
    };
  }, []);

  // Its page may ask before a link drops what was entered. A form whose edits somebody listens to is theirs to ask for.
  const page = useUnsaved();
  const unsaved = props.onEdit ? null : page;
  const told = props.onEdit ?? (unsaved ? () => unsaved.holds(form, true) : undefined);
  const latest = useRef(refused);
  latest.current = refused;
  const { edited, listeners } = useEdits(form, () => {
    told?.();
    if (!latest.current) return;
    // Once the form is drawn again: a list's or a day's value is in a control that follows it.
    setTimeout(() => {
      const [root, sent] = [form.current, latest.current?.sent];
      if (!root || !sent) return;
      const others = [...sent].filter(([name, value]) => held(root, name) !== value).map(([name]) => name);
      setChanged((before) => (others.every((name) => before.has(name)) ? before : new Set([...before, ...others])));
    }, 0);
  });
  useEffect(() => () => unsaved?.holds(form, false), [unsaved]);

  // `round` counts the refusals: each moves the focus.
  useEffect(() => {
    if (round === 0) return;
    const invalid = form.current?.querySelector<HTMLElement>(INVALID);
    // Enter in the field that is refused: the person goes on where they are. Where a pressed button takes no focus (a
    // phone, Safari), they may have scrolled away from it meanwhile.
    if (invalid?.contains(document.activeElement)) {
      document.activeElement?.scrollIntoView({ block: 'nearest' });
      return;
    }
    // An editor of several controls (a day's parts, a required yes or no, a choice list) takes no focus itself: its
    // first control does.
    const control = invalid?.matches('div:not([tabindex])') ? firstControl(invalid) : null;
    (control ?? invalid ?? summaryRef.current)?.focus();
  }, [round]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    // A form in a dialog drawn from inside this one: React passes its event on, the page doesn't.
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    if (busy || props.submit === null) return;
    // All of them, so every field that isn't done says so.
    if ([...checks.current].map((check) => check()).includes(false)) {
      setRefused(null);
      setRound((value) => value + 1);
      return;
    }
    const data = new FormData(event.currentTarget);
    const sent = new Map([...fieldsShown(event.currentTarget)].map((name) => [name, held(event.currentTarget, name)]));
    const submitter = (event.nativeEvent as SubmitEvent).submitter ?? null;
    setBusy(true);
    setRefused(null);
    try {
      await props.onSubmit(data, submitter);
      unsaved?.holds(form, false);
    } catch (error) {
      const found = problemOf(error);
      if (found.handled) return;
      const named = found.problem.errors?.length ? undefined : props.codeFields?.[found.problem.code];
      const shown = fieldsShown(form.current);
      const field = (typeof named === 'string' ? [named] : (named ?? [])).find((name) => shown.has(name));
      const refusal = { problem: found.problem, about: props.about, field: field ?? null, shown };
      const told = Object.keys(wordsOf(refusal, undefined, translator).fields);
      setRefused({ ...refusal, sent: new Map(told.map((name) => [name, sent.get(name) ?? ''])) });
      setChanged(NONE);
      props.onProblem?.(found.problem);
      setRound((value) => value + 1);
    } finally {
      setBusy(false);
    }
  }

  const fields = (
    <>
      {summary && (
        <Notice ref={summaryRef} kind="error" tabIndex={-1}>
          {summary.split('\n').map((line) => (
            <p key={line}>{line}</p>
          ))}
        </Notice>
      )}
      {props.children}
    </>
  );
  const buttons = (
    <Actions className="form-actions">
      {props.submit !== null && (
        <Button
          type="submit"
          {...(props.quiet ? {} : { variant: 'contained', color: 'primary' })}
          disabled={props.disabled ?? false}
          loading={busy}
          // Seen, not read out: `aria-busy` says it, and the button keeps its name.
          loadingIndicator={<CircularProgress aria-hidden color="inherit" size={16} />}
          aria-busy={busy || undefined}
        >
          {props.submit}
        </Button>
      )}
      {props.actions}
    </Actions>
  );
  const root = {
    ref: form,
    className: props.className ?? 'form',
    onSubmit: submit,
    noValidate: true,
    'aria-label': props.label,
    ...listeners,
  };
  return (
    <FormContext.Provider value={{ errors, busy, guard, edited }}>
      {props.frame ? (
        <FramedRoot {...root}>{props.frame(<Fields>{fields}</Fields>, buttons)}</FramedRoot>
      ) : (
        <FormRoot {...root}>
          {fields}
          {buttons}
        </FormRoot>
      )}
    </FormContext.Provider>
  );
}
