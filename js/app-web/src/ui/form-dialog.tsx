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
 * - A second way to act ("Remove", a link to the page of what it edits) is `more`: in the foot too, at the other end from
 *   the saving button. A `ConfirmButton` there asks in the place of all the buttons, as the dialog does itself.
 * - What it does by itself besides saving (deleting the item) ends with `useDialogDone()`, which closes it without a
 *   question. A button in it that leads to something else in its place goes through `useDialogLeave()`, which asks first;
 *   links do by themselves.
 * - An address can name what is gone: `gone` says so in the place of the form. Where there can be no form yet (nobody to
 *   choose), `instead` says why, with its own buttons.
 * - A dialog over it only for what is needed to go on (a new category for a new item): beside it, not in its children.
 */
import Box from '@mui/material/Box';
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
import { AskElsewhere, type Confirmation } from './confirm-button';
import { Dialog, DialogBody, DialogFoot } from './dialog';
import { firstControl } from './focus';
import { Form, useFormState } from './form';
import { LongForm } from './form-columns';
import { Loaded } from './loaded';

/** The ways out of the dialog for a part of it. */
const Ways = createContext<{ done(): void; leave(go: () => void): void }>({
  done: () => undefined,
  leave: (go) => go(),
});

/** Closes the dialog around what calls it, without a question: what it did leaves nothing to save. */
export const useDialogDone = (): (() => void) => useContext(Ways).done;

/** For what leads away from the form in the dialog around it: runs `go`, after the question when something was entered. */
export const useDialogLeave = (): ((go: () => void) => void) => useContext(Ways).leave;

/** What it asks in the place of its buttons. */
interface Asked {
  question: string;
  yes: string;
  no: string;
  onYes(): void;
  /** Where the focus goes after "no". */
  back(): void;
  /** Whether it is about what was entered: that question comes before any other. */
  discards: boolean;
}

/** In the place of the buttons while it asks: the question at the left, or over its answers on a phone. */
const Question = styled('div')({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px 16px',
  // A longer one takes two lines beside its answers before it goes over them.
  '& > p': { margin: 0, fontWeight: 550, flex: '1 1 12rem', minWidth: 0, overflowWrap: 'anywhere' },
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
    /** Saves. What it throws is shown and the dialog stays; `false` leaves it to the page (see above). */
    onSubmit(data: FormData, submitter: HTMLElement | null): Promise<unknown>;
    /** `sm`, 600 px, for a short form; `md`, 900 px, for a long one. */
    maxWidth?: 'xs' | 'sm' | 'md';
    /** What the form needs before it can be shown: what `useApi` gives. */
    reading?: { loading: boolean; problem: Problem | null; reload(): void };
    /** Said in the place of the form: there is no such thing (any more). */
    gone?: string | false | undefined;
    /** In the place of the form and its buttons: why there can be none yet, with the ways on. */
    instead?: ReactNode;
    /** A second way to act, in the foot at the other end from the saving button. */
    more?: ReactNode;
    children: ReactNode;
  } & Pick<ComponentProps<typeof Form>, 'submit' | 'disabled' | 'codeFields' | 'notes' | 'onProblem' | 'className'>,
) {
  const { title, onClose, onSubmit, maxWidth, reading, gone, instead, more, children, ...form } = props;
  const { t } = useI18n();
  const questionId = useId();
  const body = useRef<HTMLDivElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const changed = useRef(false);
  const sending = useRef(false);
  /** It is saved, and closes once the browser has gone back: pressed again meanwhile, it sends nothing. */
  const saved = useRef(false);
  /** The question that stands in the place of the buttons, one at a time. */
  const [asked, setAsked] = useState<Asked | null>(null);
  /** The question was answered with "no": where the focus goes once the buttons are back. */
  const back = useRef<(() => void) | null>(null);

  const leave = (go: () => void) => {
    if (sending.current) return;
    if (!changed.current) return go();
    if (asked?.discards) return setAsked({ ...asked, onYes: go });
    const field = body.current?.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
    setAsked({
      question: t('app.discard.question'),
      yes: t('app.discard.yes'),
      no: t('app.discard.no'),
      onYes: go,
      back: () => (field?.isConnected ? field : body.current && firstControl(body.current))?.focus(),
      discards: true,
    });
  };
  const stay = () => {
    back.current = asked?.back ?? null;
    setAsked(null);
  };
  /** The question of a button in the foot. */
  const askInFoot = ({ onConfirm, focus, ...words }: Confirmation) => {
    const question: Asked = {
      ...words,
      onYes: () => {
        back.current = focus;
        setAsked(null);
        onConfirm();
      },
      back: focus,
      discards: false,
    };
    setAsked(question);
    return () => setAsked((now) => (now === question ? null : now));
  };
  useEffect(() => {
    if (asked) keep.current?.focus();
    else back.current?.();
    back.current = null;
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
  const ready = !gone && !instead && (!reading || (!reading.loading && !reading.problem));
  const here = ready || Boolean(instead);
  const started = useRef(here);
  useEffect(() => {
    if (!ready) {
      // Without its form (what it edits is gone) nothing entered is left to ask about.
      changed.current = false;
      setAsked(null);
    }
    if (!here || started.current) return;
    started.current = true;
    if (body.current && !body.current.contains(document.activeElement)) firstControl(body.current)?.focus();
  }, [ready, here]);

  /** A link in it leads away from the form, unless it opens a tab of its own. */
  const followed = (event: MouseEvent) => {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
    const apart = event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || link?.target === '_blank';
    if (!link || apart || !changed.current) return;
    event.preventDefault();
    event.stopPropagation();
    leave(() => link.click());
  };

  const ways = { done, leave };
  const buttons = (row: ReactNode) => (
    <>
      {/* Only hidden while it asks: a link in it is followed after "Discard". */}
      <div hidden={asked !== null}>{row}</div>
      {asked && (
        <Question role="group" aria-labelledby={questionId}>
          <p id={questionId}>{asked.question}</p>
          <Actions>
            <Button
              variant="contained"
              color="error"
              onClick={() => {
                if (asked.discards) changed.current = false;
                asked.onYes();
              }}
            >
              {asked.yes}
            </Button>
            <Button ref={keep} onClick={stay}>
              {asked.no}
            </Button>
          </Actions>
        </Question>
      )}
    </>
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
            // Nor while a question stands: its saving button is out of sight.
            if (saved.current || asked) return;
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
          actions={
            <>
              <Cancel onClick={() => leave(onClose)} />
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
                <LongForm ref={body} onClickCapture={followed} onFocusCapture={() => asked && setAsked(null)}>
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
        <DialogBody>
          <div ref={body}>{instead}</div>
        </DialogBody>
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
