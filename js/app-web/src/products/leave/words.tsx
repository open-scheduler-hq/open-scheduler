/**
 * Leave's words (M10 spec §9): what the elements and the library say of bookings, types and resources, said of leave
 * and people. The texts are the app's, under `app.leave.words.<code>`, each for the code it replaces.
 */
import type { Messages, Registry } from '@open-scheduler/core';
import type { ReactNode } from 'react';
import { InProductWords, productRegistry, productWords } from '../words';

const LEAVE = 'products.leave';

/** The replaced codes with Leave's texts; the same object each time. */
export const leaveWords = (language: 'en' | 'de'): Messages => productWords(LEAVE, language);

/** `base` with Leave's words after its own texts, for the elements a Leave page shows; one per `base`. */
export const leaveRegistry = (base: Registry): Registry => productRegistry(LEAVE, base);

/** The app's own components under it speak of leave too. */
export function LeaveWords(props: { children: ReactNode }) {
  return <InProductWords product={LEAVE}>{props.children}</InProductWords>;
}
