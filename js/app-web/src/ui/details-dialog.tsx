/**
 * What a line of a list is about, over that list: the facts scroll, the buttons stay in view under them. Its address is a
 * `useQueryDialog`. A comment typed under a button isn't dropped without a question. A form that one of its buttons
 * opens (a `FormDialog`) takes its place: it stays, out of sight, and is there again when the form has gone.
 */
import { type ReactNode, useRef } from 'react';
import { JoinedActions } from './actions';
import { AskElsewhere } from './confirm-button';
import { Dialog, DialogBody, DialogFoot } from './dialog';
import { useLeaving } from './leaving';

export function DetailsDialog(props: {
  title: string;
  onClose(): void;
  children: ReactNode;
  /** Its buttons; without any, there is no line for them. */
  foot?: ReactNode;
}) {
  const foot = useRef<HTMLDivElement>(null);
  const discarded = useRef(false);
  const typed = () => [...(foot.current?.querySelectorAll('textarea') ?? [])].some((field) => field.value.trim());
  const { asked, leave, stay, followed, askInFoot, buttons } = useLeaving({
    holds: () => !discarded.current && typed(),
    onDiscard: () => {
      discarded.current = true;
    },
    onClose: props.onClose,
    body: foot,
  });
  return (
    <Dialog
      title={props.title}
      parts
      yields
      onClose={(how) => (asked && how === 'escape' ? stay() : leave(props.onClose))}
    >
      <DialogBody foot>
        <div onClickCapture={followed}>{props.children}</div>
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
