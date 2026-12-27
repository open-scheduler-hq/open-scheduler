/**
 * A form over the page it belongs to: what adds or edits one thing opens this over the list, and the list stays where
 * it was. The fields scroll; the saving button and "Cancel" stay in view. A dialog in which something was entered asks
 * before it goes, whichever way out is taken: Escape, its close button, "Cancel", a link in it, the browser's Back.
 *
 *     {dialog.value && (
 *       <FormDialog
 *         title={t('…new')}
 *         submit={t('app.save')}
 *         onClose={dialog.close}
 *         onSubmit={async (data) => {
 *           const made = await unwrap(client.POST(…));  // what it throws is shown, a field's beside the field
 *           say(t('app.admin.saved'));                  // the page's status line
 *           reload();
 *           focusRow(made.id);
 *         }}
 *       >
 *         <Field name="name" label={t('…name')} required />
 *       </FormDialog>
 *     )}
 *
 * - Draw it while it is open, beside the list, not inside a row, a menu or another form.
 * - Its address, if it has one: `useQueryDialog` or `useRouteDialog` (routing/dialog-address.ts). Without one, the
 *   page holds it in its state. Where the focus goes after saving: `useFocusRow` (focus-row.ts).
 * - `onSubmit` done, the dialog closes itself (`onClose`). When it went to another page, or stays open on purpose, it
 *   gives `false`.
 * - What it must read first goes into `reading`, not around the dialog: it is there at once and can be closed.
 * - `maxWidth="md"` for a long form, with `FormColumns` and `FormPart` (form-columns.tsx) for two columns.
 * - Changes are noticed in every field that is sent with the form, and in `CustomFields`. An editor that holds its
 *   value elsewhere (a picture, a list in a state) calls `useFormState().edited()`.
 * - What it does by itself besides saving (deleting the item) ends with `useDialogDone()`, which closes it without a
 *   question.
 * - An address can name what is gone: `gone` says so in the place of the form.
 * - A dialog over it only for what is needed to go on (a new category for a new item): beside it, not in its children.
 */
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import type { Problem } from '@open-scheduler/core';
import {
  type ComponentProps,
  createContext,
  type MouseEvent,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { useI18n } from '../i18n/provider';
import { useHoldBack } from '../routing/hold-back';
import { Actions } from './actions';
import { Dialog, DialogBody, DialogFoot } from './dialog';
import { firstControl } from './focus';
import { Form, useFormState } from './form';
import { LongForm } from './form-columns';
import { Loaded } from './loaded';

const Done = createContext<() => void>(() => undefined);

/** Closes the dialog around what calls it, without a question: what it did leaves nothing to save. */
export const useDialogDone = (): (() => void) => useContext(Done);

/** In the place of the buttons while it asks: the question at the left, or over its answers on a phone. */
const Question = styled('div')({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px 16px',
  '& > p': { margin: 0, fontWeight: 550 },
  '& > div': { marginLeft: 'auto' },
});

/** "Cancel"; off while the form is sent, as what was sent can't be taken back. */
function Cancel(props: { onClick(): void }) {
  const { t } = useI18n();
  const { busy } = useFormState();
  return (
    <Button disabled={busy} onClick={props.onClick}>
      {t('app.cancel')}
    </Button>
  );
}

export function FormDialog(
  props: {
    title: string;
    /** Closes it: after saving, and on every way out. */
    onClose(): void;
    /** Saves. What it throws is shown and the dialog stays; `false` leaves it to the page (see above). */
    onSubmit(data: FormData, submitter: HTMLElement | null): Promise<unknown>;
    /** `sm`, 600 px, for a short form; `md`, 900 px, for a long one. */
    maxWidth?: 'xs' | 'sm' | 'md';
    /** What the form needs before it can be shown: what `useApi` gives. */
    reading?: { loading: boolean; problem: Problem | null; reload(): void };
    /** Said in the place of the form: there is no such thing (any more). */
    gone?: string | false | undefined;
    children: ReactNode;
  } & Pick<ComponentProps<typeof Form>, 'submit' | 'disabled' | 'codeFields' | 'notes' | 'onProblem' | 'className'>,
) {
  const { title, onClose, onSubmit, maxWidth, reading, gone, children, ...form } = props;
  const { t } = useI18n();
  const questionId = useId();
  const body = useRef<HTMLDivElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const changed = useRef(false);
  const sending = useRef(false);
  /** It is saved, and closes once the browser has gone back: pressed again meanwhile, it sends nothing. */
  const saved = useRef(false);
  /** What had the focus when the question came. */
  const before = useRef<HTMLElement | null>(null);
  /** The question is asked: what to do once the answer is "Discard". */
  const [asked, setAsked] = useState<{ go(): void } | null>(null);

  const leave = (go: () => void) => {
    if (sending.current) return;
    if (!changed.current) return go();
    if (!asked) before.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setAsked({ go });
  };
  const stay = () => {
    setAsked(null);
    const field = before.current?.isConnected && body.current?.contains(before.current) ? before.current : null;
    (field ?? (body.current && firstControl(body.current)))?.focus();
  };
  useEffect(() => {
    if (asked) keep.current?.focus();
  }, [asked]);

  useHoldBack(
    () => changed.current || sending.current,
    (go) => leave(go ?? onClose),
  );
  const done = () => {
    changed.current = false;
    onClose();
  };

  // What it had to read is there: the reader starts at the first field, as in a form that was there at once.
  const ready = !gone && (!reading || (!reading.loading && !reading.problem));
  const started = useRef(ready);
  useEffect(() => {
    if (!ready) {
      // Without its form (what it edits is gone) nothing entered is left to ask about.
      changed.current = false;
      setAsked(null);
      return;
    }
    if (started.current) return;
    started.current = true;
    if (body.current && !body.current.contains(document.activeElement)) firstControl(body.current)?.focus();
  }, [ready]);

  /** A link in it leads away from the form, unless it opens a tab of its own. */
  const followed = (event: MouseEvent) => {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
    const apart = event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || link?.target === '_blank';
    if (!link || apart || !changed.current) return;
    event.preventDefault();
    event.stopPropagation();
    leave(() => link.click());
  };

  const buttons = (row: ReactNode) =>
    asked ? (
      <Question role="group" aria-labelledby={questionId}>
        <p id={questionId}>{t('app.discard.question')}</p>
        <Actions>
          <Button
            variant="contained"
            color="error"
            onClick={() => {
              changed.current = false;
              asked.go();
            }}
          >
            {t('app.discard.yes')}
          </Button>
          <Button ref={keep} onClick={stay}>
            {t('app.discard.no')}
          </Button>
        </Actions>
      </Question>
    ) : (
      row
    );

  return (
    <Dialog
      title={title}
      parts
      {...(maxWidth ? { maxWidth } : {})}
      onClose={(how) => (asked && how === 'escape' ? stay() : leave(onClose))}
    >
      {ready ? (
        <Form
          {...form}
          onEdit={() => {
            changed.current = true;
          }}
          onSubmit={async (data, submitter) => {
            if (saved.current) return;
            sending.current = true;
            try {
              if ((await onSubmit(data, submitter)) === false) return;
              saved.current = true;
              changed.current = false;
            } finally {
              sending.current = false;
            }
            onClose();
          }}
          actions={<Cancel onClick={() => leave(onClose)} />}
          frame={(fields, row) => (
            <>
              <DialogBody foot>
                {/* Back in the fields, the reader has answered. */}
                <LongForm ref={body} onClickCapture={followed} onFocusCapture={() => asked && setAsked(null)}>
                  {fields}
                </LongForm>
              </DialogBody>
              <DialogFoot>{buttons(row)}</DialogFoot>
            </>
          )}
        >
          <Done value={done}>{children}</Done>
        </Form>
      ) : (
        <>
          <DialogBody foot>
            <Loaded
              loading={!gone && (reading?.loading ?? false)}
              problem={gone ? null : (reading?.problem ?? null)}
              reload={reading?.reload ?? stay}
            >
              {gone && <p>{gone}</p>}
            </Loaded>
          </DialogBody>
          <DialogFoot>
            <Actions>
              {gone ? <Button onClick={onClose}>{t('app.close')}</Button> : <Cancel onClick={onClose} />}
            </Actions>
          </DialogFoot>
        </>
      )}
    </Dialog>
  );
}
