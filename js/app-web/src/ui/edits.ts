/**
 * Whether the reader changed something in a form, whatever kind of field it is in. Not every field says so itself: a
 * list opened with a mouse and a calendar put their choice into a hidden control, and a row is added or taken away by a
 * button. So each press is followed by a look at what the form would send. What comes into it between two presses (an
 * answer of the server's) is no edit. Typing something and taking it back is one; what is typed only to find a choice
 * (`FINDS`) is none, until one is chosen.
 */
import { type RefObject, type SyntheticEvent, useCallback, useRef } from 'react';

/** On a box that only searches: what is typed there isn't sent. */
export const FINDS = { 'data-finds': '' };

/** What `form` would send now, as one text. */
function sent(form: HTMLFormElement): string {
  return JSON.stringify(
    [...new FormData(form)].map(([name, value]) => [
      name,
      typeof value === 'string' ? value : [value.name, value.size],
    ]),
  );
}

export function useEdits(form: RefObject<HTMLFormElement | null>, onEdit: (() => void) | undefined) {
  const told = useRef(onEdit);
  told.current = onEdit;
  const edited = useCallback(() => told.current?.(), []);

  /** Events come here from what floats over the form too: from its lists and calendars, not from another dialog. */
  const own = ({ target }: SyntheticEvent) => {
    const dialog = target instanceof Element ? target.closest('.dialog') : null;
    return dialog === null || dialog.contains(form.current);
  };
  const typed = (event: SyntheticEvent) => {
    const finds = event.target instanceof Element && event.target.matches('[data-finds]');
    if (own(event) && !finds) edited();
  };
  const pressed = (event: SyntheticEvent) => {
    const root = form.current;
    if (!root || !own(event)) return;
    const before = sent(root);
    // After the press has done its work and the form is drawn again.
    setTimeout(() => {
      if (form.current && sent(form.current) !== before) edited();
    }, 0);
  };
  const listeners = onEdit
    ? { onInput: typed, onChange: typed, onClickCapture: pressed, onKeyDownCapture: pressed }
    : {};
  return { edited, listeners };
}
