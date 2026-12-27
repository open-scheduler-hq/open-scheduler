/**
 * What a line of a list is about, over that list: the facts scroll, the buttons stay in view under them. Its address is a
 * `useQueryDialog`. A comment typed under a button isn't dropped without a question. A form that one of its buttons
 * opens (a `FormDialog`) takes its place: it stays, out of sight, and is there again when the form has gone.
 */
import { createContext, type MouseEvent, type ReactNode, useContext, useRef } from 'react';
import { JoinedActions } from './actions';
import { AskElsewhere } from './confirm-button';
import { Dialog, DialogBody, DialogFoot } from './dialog';
import { useLeaving } from './leaving';

const Sections = createContext<'h2' | 'h3'>('h2');

/** What the parts of a page are headed with, which stand in a dialog too: there, under the dialog's own title. */
export const useSectionHeading = () => useContext(Sections);

/** Whether a click follows a link that only adds to the address: what it opens stands over all that is there now. */
function opensOver({ target }: MouseEvent): boolean {
  const link = target instanceof Element ? target.closest<HTMLAnchorElement>('a[href]') : null;
  const { origin, pathname, search } = window.location;
  if (!link || link.origin !== origin || link.pathname !== pathname) return false;
  const next = new URLSearchParams(link.search);
  return [...new URLSearchParams(search)].every(([name, value]) => next.get(name) === value);
}

export function DetailsDialog(props: {
  title: string;
  onClose(): void;
  children: ReactNode;
  /** Its buttons; without any, there is no line for them. */
  foot?: ReactNode;
  /** `md` for what has parts beside each other; `sm` otherwise. */
  maxWidth?: 'md';
}) {
  const foot = useRef<HTMLDivElement>(null);
  const discarded = useRef(false);
  /** What holds the text that was typed, in the foot or among the facts: "Keep editing" leads back to it. */
  const typing = useRef<HTMLElement>(null);
  const typed = () => {
    const fields = foot.current?.closest('[role="dialog"]')?.querySelectorAll('textarea') ?? [];
    typing.current = [...fields].find((field) => field.value.trim())?.parentElement ?? null;
    return typing.current !== null;
  };
  const { asked, leave, stay, followed, askInFoot, buttons } = useLeaving({
    holds: () => !discarded.current && typed(),
    onDiscard: () => {
      discarded.current = true;
    },
    onClose: props.onClose,
    body: typing,
    addressed: true,
  });
  return (
    <Dialog
      title={props.title}
      parts
      yields
      {...(props.maxWidth ? { maxWidth: props.maxWidth } : {})}
      onClose={(how) => (asked && how === 'escape' ? stay() : leave(props.onClose))}
    >
      <DialogBody foot>
        <Sections value="h3">
          <div onClickCapture={(event) => opensOver(event) || followed(event)}>{props.children}</div>
        </Sections>
      </DialogBody>
      <DialogFoot ref={foot} sx={{ '&:not(:has(button))': { borderTop: 0, paddingTop: 0 } }}>
        {buttons(
          <JoinedActions>
            <AskElsewhere value={askInFoot}>{props.foot}</AskElsewhere>
          </JoinedActions>,
        )}
      </DialogFoot>
    </Dialog>
  );
}
