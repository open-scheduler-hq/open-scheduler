/**
 * Resource planning's words (M10 spec §9): what the elements and the library say of bookings, types and resources,
 * said of allocations, projects, people and open roles. The texts are the app's, under `app.planning.words.<code>`,
 * each for the code it replaces.
 */
import type { Messages, Registry } from '@open-scheduler/core';
import type { ReactNode } from 'react';
import { InProductWords, productRegistry, productWords } from '../words';

export const PLANNING = 'products.planning';

/** The replaced codes with Planning's texts; the same object each time. */
export const planningWords = (language: 'en' | 'de'): Messages => productWords(PLANNING, language);

/** `base` with Planning's words after its own texts, for the elements a Planning page shows; one per `base`. */
export const planningRegistry = (base: Registry): Registry => productRegistry(PLANNING, base);

/** The app's own components under it speak of allocations and projects too. */
export function PlanningWords(props: { children: ReactNode }) {
  return <InProductWords product={PLANNING}>{props.children}</InProductWords>;
}
