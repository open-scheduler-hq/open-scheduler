/**
 * Resource planning's pages (M10 spec §7.2), by the `page` its product declares: everyone's (Schedule, My schedule,
 * Projects) and the planners' (Reports, Settings). Which ones a person sees, the product's declared permissions decide;
 * each speaks of projects, clients, people, open roles and allocations (§9).
 */
import type { ComponentType } from 'react';
import { areaOf } from '../../routing/area';
import { pagesOf } from '../../routing/on-demand';
import type { BuiltinPageProps } from '../builtin';
import { PlanningWords } from './words';

/** The script of everyone's pages: it comes when one is opened, or ahead of that (../ahead.ts). */
export const PLANNING = areaOf(() => import('./everyone'));

const everyone = pagesOf(PLANNING, { wide: true });
/** The planners'. */
const manage = pagesOf(() => import('./manage'), { wide: true });

/** `Body` under Planning's words, so the library's texts it shows speak as Planning does. */
export const inPlanningWords = (Body: ComponentType<BuiltinPageProps>) =>
  function PlanningPage(props: BuiltinPageProps) {
    return (
      <PlanningWords>
        <Body {...props} />
      </PlanningWords>
    );
  };

export const PLANNING_PAGES: Readonly<Record<string, ComponentType<BuiltinPageProps>>> = {
  'planning.home': inPlanningWords(everyone((pages) => pages.SchedulePage)),
  'planning.mine': inPlanningWords(everyone((pages) => pages.MySchedulePage)),
  'planning.projects': inPlanningWords(everyone((pages) => pages.ProjectsPage)),
  'planning.reports': inPlanningWords(manage((pages) => pages.ReportsPage)),
  'planning.settings': inPlanningWords(manage((pages) => pages.SettingsPage)),
};
