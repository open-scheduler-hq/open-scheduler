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
 *   gives `false`; `'stay'` when it stays open on what is saved now, so that closing it asks nothing.
 * - What it must read first goes into `reading`, not around the dialog: it is there at once and can be closed.
 * - `maxWidth="md"` for a long form, with `FormColumns` and `FormPart` (form-columns.tsx) for two columns.
 * - Changes are noticed in every field that is sent with the form, and in `CustomFields`. An editor that holds its
 *   value elsewhere (a picture, a list in a state) calls `useFormState().edited()`.
 * - A second way to act ("Remove", a link to the page of what it edits) is `more`: in the foot too, at the other end from
 *   the saving button. A `ConfirmButton` there asks in the place of all the buttons, as the dialog does itself.
 * - What it does by itself besides saving (deleting the item) ends with `useDialogDone()`, which closes it without a
 *   question. A button in it that leads to something else in its place goes through `useDialogLeave()`, which asks first;
 *   links do by themselves.
 * - An address can name what is gone: `gone` says so in the place of the form. Where there can be no form yet (nobody to
 *   choose), `instead` says why, with its own buttons, which stay in view as `foot`.
 * - While there is nothing to send (what was entered is sent, and goes on elsewhere), `submit` is null: the only button
 *   then reads "Close", and nothing is asked.
 * - A dialog over it only for what is needed to go on (a new category for a new item): beside it, not in its children.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import type { Problem } from '@open-scheduler/core';
import {
  type ComponentProps,
  createContext,
  type MouseEvent,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
} from 'react';
import { useI18n } from '../i18n/provider';
import { Actions } from './actions';
import { AskElsewhere } from './confirm-button';
import { Dialog, DialogBody, DialogFoot } from './dialog';
import { firstControl } from './focus';
import { Form, useFormState } from './form';
import { LongForm } from './form-columns';
import { useLeaving } from './leaving';
import { Loaded } from './loaded';

/** The ways out of the dialog for a part of it. */
const Ways = createContext<{ done(): void; leave(go: () => void): void; asks: boolean }>({
  done: () => undefined,
  leave: (go) => go(),
  asks: false,
});

/** Closes the dialog around what calls it, without a question: what it did leaves nothing to save. */
export const useDialogDone = (): (() => void) => useContext(Ways).done;

/** For what leads away from the form in the dialog around it: runs `go`, after the question when something was entered. */
export const useDialogLeave = (): ((go: () => void) => void) => useContext(Ways).leave;

/** Whether a question stands in the place of the buttons of the dialog around it: nothing is sent until it is answered. */
export const useDialogAsks = (): boolean => useContext(Ways).asks;

/** "Cancel", or "Close" with nothing to cancel; off while the form is sent, as what was sent can't be taken back. */
function Cancel(props: { nothing?: boolean; onClick(): void }) {
  const { t } = useI18n();
  const { busy } = useFormState();
  return (
    <Button disabled={busy} onClick={props.onClick}>
      {t(props.nothing ? 'app.close' : 'app.cancel')}
    </Button>
  );
}

/** At the other end of the buttons' row, away from what is pressed most; off while the form is sent, a link too. */
function More(props: { children: ReactNode; onClickCapture(event: MouseEvent): void }) {
  const { busy } = useFormState();
  return (
    <Box
      inert={busy}
      onClickCapture={props.onClickCapture}
      sx={{ marginInlineEnd: 'auto', opacity: busy ? 'var(--mui-palette-action-disabledOpacity)' : 1 }}
    >
      {props.children}
    </Box>
  );
}

export function FormDialog(
  props: {
    title: string;
    /** Closes it: after saving, and on every way out. */
    onClose(): void;
    /** Saves. What it throws is shown and the dialog stays; `false` and `'stay'` leave it to the page (see above). */
    onSubmit(data: FormData, submitter: HTMLElement | null): Promise<unknown>;
    /** `sm`, 600 px, for a short form; `md`, 900 px, for a long one. */
    maxWidth?: 'xs' | 'sm' | 'md';
    /** What the form needs before it can be shown: what `useApi` gives. */
    reading?: { loading: boolean; problem: Problem | null; reload(): void };
    /** Said in the place of the form: there is no such thing (any more). */
    gone?: string | false | undefined;
    /** In the place of the form and its buttons: why there can be none yet, with the ways on. */
    instead?: ReactNode;
    /** The buttons that belong to `instead`, in the dialog's foot. */
    foot?: ReactNode;
    /** A second way to act, in the foot at the other end from the saving button. */
    more?: ReactNode;
    children: ReactNode;
  } & Pick<
    ComponentProps<typeof Form>,
    'submit' | 'about' | 'disabled' | 'codeFields' | 'notes' | 'onProblem' | 'className'
  >,
) {
  const { title, onClose, onSubmit, maxWidth, reading, gone, instead, foot, more, children, ...form } = props;
  const { t } = useI18n();
  const body = useRef<HTMLDivElement>(null);
  const changed = useRef(false);
  const sending = useRef(false);
  /** It is saved, and closes once the browser has gone back: pressed again meanwhile, it sends nothing. */
  const saved = useRef(false);
  const { asked, leave, stay, followed, askInFoot, withdraw, buttons } = useLeaving({
    holds: () => changed.current,
    waits: () => sending.current,
    onDiscard: () => {
      changed.current = false;
    },
    onClose,
    body,
  });
  const done = () => {
    changed.current = false;
    onClose();
  };

  // What it had to read is there: the reader starts at the first field, as in a form that was there at once.
  const ready = !gone && !instead && (!reading || (!reading.loading && !reading.problem));
  const here = ready || Boolean(instead);
  const nothing = form.submit === null;
  const started = useRef(here);
  /** Something stands in the form's place: the button there that led on had the focus, and goes with it. */
  const replaced = useRef(Boolean(instead));
  useEffect(() => {
    if (!ready || nothing) {
      // Without its form (what it edits is gone), or once it is sent, nothing entered is left to ask about.
      changed.current = false;
      withdraw();
    }
    const arrives = ready && replaced.current;
    replaced.current = here && !ready;
    if (!here || (started.current && !arrives)) return;
    started.current = true;
    if (body.current && !body.current.contains(document.activeElement)) firstControl(body.current)?.focus();
  }, [ready, here, nothing, withdraw]);

  const ways = { done, leave, asks: asked };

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
            // Saved, nothing is left to lose, though it may still be drawn and its fields follow what is saved now.
            changed.current = !nothing && !saved.current;
          }}
          onSubmit={async (data, submitter) => {
            // Nor while a question stands: its saving button is out of sight.
            if (saved.current || asked) return;
            sending.current = true;
            try {
              const answer = await onSubmit(data, submitter);
              if (answer === 'stay') {
                // After the look that follows the saving press (edits.ts): what the saved form shows now is no edit.
                setTimeout(() => {
                  changed.current = false;
                }, 0);
              }
              if (answer === false || answer === 'stay') return;
              saved.current = true;
              changed.current = false;
            } finally {
              sending.current = false;
            }
            onClose();
          }}
          actions={
            <>
              <Cancel nothing={nothing} onClick={() => leave(onClose)} />
              {more && (
                <More onClickCapture={followed}>
                  <Ways value={ways}>
                    <AskElsewhere value={askInFoot}>{more}</AskElsewhere>
                  </Ways>
                </More>
              )}
            </>
          }
          frame={(fields, row) => (
            <>
              <DialogBody foot>
                {/* Back in the fields, the reader has answered. */}
                <LongForm ref={body} onClickCapture={followed} onFocusCapture={() => asked && withdraw()}>
                  {fields}
                </LongForm>
              </DialogBody>
              <DialogFoot>{buttons(row)}</DialogFoot>
            </>
          )}
        >
          <Ways value={ways}>{children}</Ways>
        </Form>
      ) : instead ? (
        <>
          <DialogBody foot={Boolean(foot)}>
            <div ref={body}>{instead}</div>
          </DialogBody>
          {foot && <DialogFoot>{foot}</DialogFoot>}
        </>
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
