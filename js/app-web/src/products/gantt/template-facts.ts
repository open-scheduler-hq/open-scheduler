/** What is said of a template wherever one is offered: how many tasks it has, and how long a plan from it runs. */
import { useMemo } from 'react';
import { useI18n } from '../../i18n/provider';
import type { PlanTemplate } from './data';
import { withWords } from './words';

/** "43 tasks, 298 days". A template's own words for its tasks aren't in the list, so it is ours that are used. */
export function useTemplateFacts(): (template: PlanTemplate) => string {
  const { t: plain, tag } = useI18n();
  return useMemo(() => {
    const said = withWords(plain, tag, {});
    return ({ tasks, days }) => said('app.gantt.template.facts', { count: tasks, days });
  }, [plain, tag]);
}

/** So much of a description as a line or two hold, where it stands among others; the page of the templates has it all. */
const ENOUGH = 140;

/** The beginning of a description somebody may have written a page of, ending with a word. */
export function oneLine(description: string | null): string {
  const text = (description ?? '').trim().replace(/\s+/g, ' ');
  if (text.length <= ENOUGH) return text;
  const cut = text.slice(0, ENOUGH);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : ENOUGH)}…`;
}
