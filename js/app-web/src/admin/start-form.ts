/**
 * What the start chosen for a new workspace gives to the dialog around it (new-workspace.tsx). The form is the dialog's
 * and stays as it is while another start is chosen, so each start draws its fields, and says here what the button in the
 * dialog's foot reads and what it sends.
 */
import {
  createContext,
  type RefObject,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

/** `submitter`: the button that was pressed. */
type Send = (data: FormData, submitter: HTMLElement | null) => Promise<void>;

interface Foot {
  /** The button's text; null while there is nothing to send. */
  submit: string | null;
  /** Whether "Check" stands there too: it sends the form as well, marked `data-check`. */
  check: boolean;
  /** What a refusal is about: it goes with that. */
  about: string;
}

type Give = (foot: Foot, send: Send) => void;

export const StartForm = createContext<Give>(() => undefined);

/** For the dialog: what the start in it gives, and `give` for the `StartForm` around that. */
export function useGiven(first: string): { foot: Foot; send: RefObject<Send>; give: Give } {
  const [foot, setFoot] = useState<Foot>({ submit: first, check: false, about: '' });
  const send = useRef<Send>(async () => undefined);
  const give = useCallback<Give>((next, how) => {
    send.current = how;
    setFoot((now) => (now.submit === next.submit && now.check === next.check && now.about === next.about ? now : next));
  }, []);
  return { foot, send, give };
}

/** For a start: gives this to the dialog while it is drawn; null when a part of it does. */
export function useStartForm(
  start: { submit: string | null; check?: boolean; about?: string; send: Send } | null,
): void {
  const give = useContext(StartForm);
  // Another one each time the start is chosen: what was refused before isn't about its new fields.
  const drawn = useId();
  // Before the browser draws, so the foot never shows another start's button.
  useLayoutEffect(() => {
    if (!start) return;
    give({ submit: start.submit, check: start.check ?? false, about: `${drawn} ${start.about ?? ''}` }, start.send);
  });
}
