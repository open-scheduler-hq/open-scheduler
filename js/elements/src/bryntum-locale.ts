/** Applies a tag's Bryntum locale (`locale.ts`) to the page: Bryntum's `LocaleManager` is global (docs/bryntum.md). */
import { LocaleManager } from '@bryntum/core-community';
import { bryntumLocale } from './locale';

/** Applies `tag`'s Bryntum locale to the page; Bryntum ignores a locale that shows already. */
export function applyBryntumLocale(tag: string): void {
  void LocaleManager.applyLocale(bryntumLocale(tag));
}
