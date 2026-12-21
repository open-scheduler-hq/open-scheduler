/**
 * Equipment & rooms' words (M10 spec §9): what the elements and the library say of resources, types and workspaces,
 * said of items, categories and sites. The texts are the app's, under `app.equipment.words.<code>`, each for the code
 * it replaces.
 */
import type { Messages, Registry } from '@open-scheduler/core';
import type { ReactNode } from 'react';
import { InProductWords, productRegistry, productWords } from '../words';

const EQUIPMENT = 'products.equipment';

/** The replaced codes with Equipment's texts; the same object each time. */
export const equipmentWords = (language: 'en' | 'de'): Messages => productWords(EQUIPMENT, language);

/** `base` with Equipment's words after its own texts, for the elements an Equipment page shows; one per `base`. */
export const equipmentRegistry = (base: Registry): Registry => productRegistry(EQUIPMENT, base);

/** The app's own components under it speak of items too. */
export function EquipmentWords(props: { children: ReactNode }) {
  return <InProductWords product={EQUIPMENT}>{props.children}</InProductWords>;
}
