/**
 * Resource planning's pages (M10 spec §7.2), by the `page` its product declares: everyone's (Schedule, My schedule,
 * Projects) and the planners' (Reports, Settings). Which ones a person sees, the product's declared permissions decide;
 * each speaks of projects, clients, people, open roles and allocations (§9).
 */
import type { ComponentType } from 'react';
import type { BuiltinPageProps } from '../builtin';
import { MySchedulePage } from './mine';
import { ProjectsPage } from './projects';
import { ReportsPage } from './reports';
import { SchedulePage } from './schedule';
import { SettingsPage } from './settings';
import { PlanningWords } from './words';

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
  'planning.home': inPlanningWords(SchedulePage),
  'planning.mine': inPlanningWords(MySchedulePage),
  'planning.projects': inPlanningWords(ProjectsPage),
  'planning.reports': inPlanningWords(ReportsPage),
  'planning.settings': inPlanningWords(SettingsPage),
};
