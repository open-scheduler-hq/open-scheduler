/**
 * The words of the product a workspace belongs to (M10 spec §2.4, §9), for pages every product shares, such as a
 * booking's: under it the texts say what the product says; the engine's words for a workspace of the organization's own.
 */
import type { Messages } from '@open-scheduler/core';
import type { ReactNode } from 'react';
import { useI18n, WordsProvider } from '../i18n/provider';
import { leaveWords } from './leave/words';
import { useShell } from './shell-data';

const WORDS: Readonly<Record<string, (language: 'en' | 'de') => Messages>> = { 'products.leave': leaveWords };
const NONE: Messages = {};

/** The product `workspace` belongs to, among those the person sees; null for none. */
export function useProductOf(workspace: string | undefined): string | null {
  return useShell()?.shown.find((item) => item.workspace === workspace)?.product.id ?? null;
}

export function ProductWords(props: { workspace: string | undefined; children: ReactNode }) {
  const { language } = useI18n();
  const product = useProductOf(props.workspace);
  const words = product ? WORDS[product]?.(language) : undefined;
  return <WordsProvider messages={words ?? NONE}>{props.children}</WordsProvider>;
}
