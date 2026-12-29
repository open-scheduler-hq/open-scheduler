/**
 * What was entered in the forms of a page and isn't saved. Around them stands `KeepsUnsaved` (keeps-unsaved.tsx), which
 * asks before a link drops it. Apart from it, so that the first page, which has a form, needn't load a dialog.
 */
import { createContext, type MouseEvent, useContext } from 'react';

export interface Unsaved {
  /** Something was entered in `form`, or nothing in it is left to lose: it was saved, or is gone. */
  holds(form: object, something: boolean): void;
  /** For the click on a link that leads to another page. */
  followed(event: MouseEvent<HTMLAnchorElement>): void;
}

export const UnsavedContext = createContext<Unsaved | null>(null);

/** Null where no page asks. */
export function useUnsaved(): Unsaved | null {
  return useContext(UnsavedContext);
}
