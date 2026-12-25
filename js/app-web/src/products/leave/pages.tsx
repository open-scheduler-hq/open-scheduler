/** Leave's pages (M10 spec §5.3), by the `page` its product declares. */
import type { ComponentType } from 'react';
import { pagesOf } from '../../routing/on-demand';
import type { BuiltinPageProps } from '../builtin';
import { CalendarPage } from './calendar';
import { HomePage } from './home';
import { LeaveWords } from './words';

export type { BuiltinPageProps } from '../builtin';

/** Their script comes when one of them is opened. */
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
  'leave.home': inLeaveWords(HomePage),
  'leave.calendar': inLeaveWords(CalendarPage),
  'leave.approvals': inLeaveWords(manage((pages) => pages.LeaveApprovalsPage)),
  'leave.reports': inLeaveWords(manage((pages) => pages.ReportsPage)),
  'leave.settings': inLeaveWords(manage((pages) => pages.SettingsPage)),
};
