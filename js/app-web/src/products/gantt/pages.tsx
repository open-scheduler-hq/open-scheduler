/**
 * Gantt plans' pages (M12 spec §5.1), by the `page` its product declares: Plans, and over it the dialogs or, at
 * `?plan=<id>`, one plan; and for those who may make plans, the templates they start from.
 */
import type { ComponentType } from 'react';
import { areaOf } from '../../routing/area';
import { pagesOf } from '../../routing/on-demand';
import type { BuiltinPageProps } from '../builtin';

/** The script of the pages: it comes when one is opened, or ahead of that (../ahead.ts). */
export const GANTT_AREA = areaOf(() => import('./everyone'));

const everyone = pagesOf(GANTT_AREA);

export const GANTT_PAGES: Readonly<Record<string, ComponentType<BuiltinPageProps>>> = {
  'gantt.home': everyone((pages) => pages.PlansPage),
  'gantt.templates': everyone((pages) => pages.TemplatesPage),
};
