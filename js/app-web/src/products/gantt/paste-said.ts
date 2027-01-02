/** What is said after a paste (M12 spec §5.1). Nothing here needs a browser. */
import type { Translator } from '@open-scheduler/core';
import type { ChangeNote } from './data';
import type { Words } from './words';

/**
 * What the server notes of dates that didn't hold, as the chart says it after a bar was dropped: the first in its
 * words, and how many there are besides.
 */
export function heldNotes(notes: readonly ChangeNote[], { t }: Words, translator: Translator): string[] {
  const [first, ...others] = notes;
  if (!first) return [];
  const said = translator.t(first.code, first.params);
  return others.length > 0 ? [said, t('app.gantt.paste.notHeld', { count: others.length })] : [said];
}
