/**
 * Leave's Settings (M10 spec §5.3), for HR: the leave types, how leave is approved, how many of a team may be away,
 * the allowances per location, the leave year and blocked periods. Each section saves on its own and is read again
 * afterwards, so it always shows what is stored. What isn't here (custom fields, other rules) is the workspace's own
 * administration, Advanced.
 */
import { Loaded } from '../../ui/loaded';
import { Page, Readable } from '../../ui/page';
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
          <Readable>
            <TypesSection workspace={props.workspace} data={data} reload={leave.reload} />
            <ApprovalSection workspace={props.workspace} data={data} reload={leave.reload} />
            <MaxAwaySection workspace={props.workspace} data={data} reload={leave.reload} />
            {data.quotas.length > 0 && (
              <>
                <AllowancesSection data={data} />
                <LeaveYearSection data={data} reload={leave.reload} />
              </>
            )}
            <BlockedSection workspace={props.workspace} data={data} />
          </Readable>
        )}
      </Loaded>
    </Page>
  );
}
