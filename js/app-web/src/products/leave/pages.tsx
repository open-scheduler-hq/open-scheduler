/** Leave's pages (M10 spec §5.3), by the `page` its product declares. */
import type { ComponentType } from 'react';
import { LeaveApprovalsPage } from './approvals';
import { CalendarPage } from './calendar';
import { HomePage } from './home';
import { ReportsPage } from './reports';
import { SettingsPage } from './settings';
import { LeaveWords } from './words';

/** What `ProductPage` gives a page the app ships: the product's workspace, and its title in the reader's language. */
export interface BuiltinPageProps {
  organization: string;
  workspace: string;
  title: string;
}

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
