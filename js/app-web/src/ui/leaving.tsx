/**
 * The ways out of a dialog in which something can be entered (`FormDialog`, `DetailsDialog`): each asks first when
 * something was ("Discard your changes?"), in the place of the dialog's buttons, and so do the browser's Back and a link
 * in it. The question of a `ConfirmButton` there stands in the same place, one question at a time.
 */
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import {
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { useI18n } from '../i18n/provider';
import { heldFrom, type OwnAddress, useHoldBack } from '../routing/hold-back';
import { Actions } from './actions';
import type { Confirmation } from './confirm-button';
import { firstControl, focusedNow } from './focus';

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

/** Whether a click on `link` opens it in a tab or window of its own, which leaves the page as it is. */
export function opensApart(event: MouseEvent, link: HTMLAnchorElement): boolean {
  return event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || link.target === '_blank';
}

export interface Leaving {
  /** Whether a question stands in the place of the buttons. */
  asked: boolean;
  /** Runs `go`, after the question when something was entered. */
  leave(go: () => void): void;
  /** Answers the question that stands with "no". */
  stay(): void;
  /** Takes the question that stands away: the reader went on by themselves. */
  withdraw(): void;
  /**
   * For the clicks in the dialog (`onClickCapture`): a link leads away, unless it opens a tab of its own, or something
   * over all that is there.
   */
  followed(event: MouseEvent): void;
  /** Asks a `ConfirmButton`'s question in the place of the buttons (`AskElsewhere`). */
  askInFoot(confirmation: Confirmation): () => void;
  /** The buttons, or the question in their place. */
  buttons(row: ReactNode): ReactNode;
}

export function useLeaving(props: {
  /** Whether something was entered that would be lost. */
  holds(): boolean;
  /** While what was entered is sent, nothing leads out. */
  waits?(): boolean;
  /** The question was answered with "Discard": from here on, nothing holds. */
  onDiscard(): void;
  onClose(): void;
  /** What holds the fields: "Keep editing" gives the focus back to the one that had it, or to the first. */
  body: RefObject<HTMLElement | null>;
  /** What in the query opens it, when it always has an address of its own (`useQueryDialog`), also over another dialog. */
  address?: OwnAddress;
}): Leaving {
  const { t } = useI18n();
  const { body } = props;
  const questionId = useId();
  const keep = useRef<HTMLButtonElement>(null);
  /** The question that stands in the place of the buttons, one at a time. */
  const [asked, setAsked] = useState<Asked | null>(null);
  /** The question was answered with "no": where the focus goes once the buttons are back. */
  const back = useRef<(() => void) | null>(null);

  const leave = (go: () => void) => {
    if (props.waits?.()) return;
    if (!props.holds()) return go();
    ask(go);
  };
  const ask = (go: () => void) => {
    if (props.waits?.()) return;
    if (asked?.discards) return setAsked({ ...asked, onYes: go });
    const had = focusedNow();
    setAsked({
      question: t('app.discard.question'),
      yes: t('app.discard.yes'),
      no: t('app.discard.no'),
      onYes: go,
      back: () => {
        const first = body.current && firstControl(body.current);
        // Without fields it asked for a dialog under it, or they are inside an element: back to where it was.
        const kept = had?.isConnected && (!first || body.current?.contains(had)) ? had : first;
        kept?.focus();
      },
      discards: true,
    });
  };
  const stay = () => {
    back.current = asked?.back ?? null;
    setAsked(null);
  };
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
    {
      holds: () => props.holds() || (props.waits?.() ?? false),
      drop: props.onDiscard,
      ask,
      close: () => leave(props.onClose),
    },
    props.address,
  );

  const followed = (event: MouseEvent) => {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
    const discard = link && !opensApart(event, link) ? heldFrom(link.href) : null;
    if (!link || !discard) return;
    event.preventDefault();
    event.stopPropagation();
    ask(() => discard(() => link.click()));
  };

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
                if (asked.discards) props.onDiscard();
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
  const withdraw = useCallback(() => setAsked(null), []);
  return { asked: asked !== null, leave, stay, withdraw, followed, askInFoot, buttons };
}
