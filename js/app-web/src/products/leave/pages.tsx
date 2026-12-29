/** Leave's pages (M10 spec §5.3), by the `page` its product declares. */
import type { ComponentType } from 'react';
import { areaOf } from '../../routing/area';
import { pagesOf } from '../../routing/on-demand';
import type { BuiltinPageProps } from '../builtin';
import { LeaveWords } from './words';

export type { BuiltinPageProps } from '../builtin';

/** The script of everyone's pages: it comes when one is opened, or ahead of that (../ahead.ts). */
export const LEAVE = areaOf(() => import('./everyone'));

const everyone = pagesOf(LEAVE, { wide: true });
/** For those who approve and look after it. */
const manage = pagesOf(() => import('./manage'), { wide: true });

const inLeaveWords = (Body: ComponentType<BuiltinPageProps>) =>
  function LeavePage(props: BuiltinPageProps) {
    return (
      <LeaveWords>
        <Body {...props} />
      </LeaveWords>
    );
  };

export const LEAVE_PAGES: Readonly<Record<string, ComponentType<BuiltinPageProps>>> = {
  'leave.home': inLeaveWords(everyone((pages) => pages.HomePage)),
  'leave.calendar': inLeaveWords(everyone((pages) => pages.CalendarPage)),
  'leave.approvals': inLeaveWords(manage((pages) => pages.LeaveApprovalsPage)),
  'leave.reports': inLeaveWords(manage((pages) => pages.ReportsPage)),
  'leave.settings': inLeaveWords(manage((pages) => pages.SettingsPage)),
};
