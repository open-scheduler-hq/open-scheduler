/** Leave's pages (M10 spec §5.3), by the `page` its product declares. */
import type { ComponentType } from 'react';
import type { BuiltinPageProps } from '../builtin';
import { LeaveApprovalsPage } from './approvals';
import { CalendarPage } from './calendar';
import { HomePage } from './home';
import { ReportsPage } from './reports';
import { SettingsPage } from './settings';
import { LeaveWords } from './words';

export type { BuiltinPageProps } from '../builtin';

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
  'leave.approvals': inLeaveWords(LeaveApprovalsPage),
  'leave.reports': inLeaveWords(ReportsPage),
  'leave.settings': inLeaveWords(SettingsPage),
};
