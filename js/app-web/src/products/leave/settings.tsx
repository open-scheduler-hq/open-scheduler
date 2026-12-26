/**
 * Leave's Settings (M10 spec §5.3), for HR: the leave types, how leave is approved, how many of a team may be away,
 * the allowances per location, the leave year and blocked periods. Each section saves on its own and is read again
 * afterwards, so it always shows what is stored. What isn't here (custom fields, other rules) is the workspace's own
 * administration, Advanced. Where the window has room, what may be asked for and who approves it stands beside the days
 * a person has and the blocked periods.
 */
import { Loaded } from '../../ui/loaded';
import { Page } from '../../ui/page';
import { First, SettingsColumns } from '../../ui/settings-columns';
import { useLeave } from './data';
import type { BuiltinPageProps } from './pages';

import { AllowancesSection } from './settings-allowances';
import { ApprovalSection, MaxAwaySection } from './settings-approval';
import { BlockedSection } from './settings-blocked';
import { TypesSection } from './settings-types';
import { LeaveYearSection } from './settings-year';

export function SettingsPage(props: BuiltinPageProps) {
  const leave = useLeave(props.workspace);
  const { data } = leave;
  return (
    <Page wide title={props.title}>
      <Loaded loading={leave.loading && !data} problem={data ? null : leave.problem} reload={leave.reload}>
        {data && (
          <SettingsColumns>
            <First>
              <TypesSection workspace={props.workspace} data={data} reload={leave.reload} />
              <ApprovalSection workspace={props.workspace} data={data} reload={leave.reload} />
              <MaxAwaySection workspace={props.workspace} data={data} reload={leave.reload} />
            </First>
            {data.quotas.length > 0 && (
              <div>
                <AllowancesSection data={data} />
                <LeaveYearSection data={data} reload={leave.reload} />
              </div>
            )}
            <BlockedSection workspace={props.workspace} data={data} />
          </SettingsColumns>
        )}
      </Loaded>
    </Page>
  );
}
