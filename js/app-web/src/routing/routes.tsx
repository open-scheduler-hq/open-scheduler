/** The app's routes (M7 spec §9.2 as amended by the part F plan, decision 1, and the part G plan, decision 1). */
import { Navigate, Route, Routes } from 'react-router';
import { AssignmentsPage } from '../admin/assignments';
import { CalendarPage, CalendarsPage, NewCalendarPage } from '../admin/calendars';
import { GroupPage } from '../admin/group';
import { GroupsPage } from '../admin/groups';
import { InstanceEmailPage } from '../admin/instance-email';
import { InstanceOrganizationsPage } from '../admin/instance-organizations';
import { InstanceProvidersPage } from '../admin/instance-providers';
import { InstanceSettingsPage } from '../admin/instance-settings';
import { InstanceUsersPage } from '../admin/instance-users';
import { InstanceAdminLayout, OrganizationAdminLayout } from '../admin/layout';
import { MembersPage } from '../admin/members';
import { NewWorkspacePage } from '../admin/new-workspace';
import { OrganizationPage } from '../admin/organization';
import { NewResourceTypePage, ResourceTypePage, ResourceTypesPage } from '../admin/resource-types';
import { NewResourcePage, ResourcePage, ResourcesPage } from '../admin/resources';
import { RolePage } from '../admin/role';
import { RolesPage } from '../admin/roles';
import { NewWebhookPage, WebhookPage, WebhooksPage } from '../admin/webhooks';
import { AdminWorkspacePage, AdminWorkspacesPage } from '../admin/workspaces';
import { useI18n } from '../i18n/provider';
import { ApprovalsPage } from '../pages/approvals';
import { BookingPage } from '../pages/booking';
import { ForgotPassword } from '../pages/forgot-password';
import { InboxPage } from '../pages/inbox';
import { Invitation } from '../pages/invitation';
import { LinkAccount } from '../pages/link';
import { MyBookingsPage } from '../pages/my-bookings';
import { NotFound } from '../pages/not-found';
import { ResetPassword } from '../pages/reset-password';
import { SecondFactor } from '../pages/second-factor';
import { SeriesPage } from '../pages/series';
import { Setup } from '../pages/setup';
import { SignIn } from '../pages/sign-in';
import { CheckEmail, SignUp } from '../pages/sign-up';
import { VerifyEmail } from '../pages/verify-email';
import { Welcome } from '../pages/welcome';
import { WorkspacePage } from '../pages/workspace';
import { WorkspacesPage } from '../pages/workspaces';
import { SettingsLayout } from '../settings/layout';
import { NotificationsPage } from '../settings/notifications';
import { PanelPage } from '../settings/panel';
import { PasswordPage } from '../settings/password';
import { ProfilePage } from '../settings/profile';
import { SecondFactorPage } from '../settings/second-factor';
import { SessionsPage } from '../settings/sessions';
import { SignInMethodsPage } from '../settings/sign-in';
import { TokensPage } from '../settings/tokens';
import { Page } from '../ui/page';
import { AccountLayout, Home, OrganizationLayout, RequireSession, RequireStatus, SignedOutOnly } from './guards';

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<RequireStatus />}>
        <Route path="/setup" element={<Setup />} />
        <Route element={<SignedOutOnly />}>
          <Route path="/sign-in" element={<SignIn />} />
          <Route path="/sign-in/second-factor" element={<SecondFactor />} />
          <Route path="/sign-in/link" element={<LinkAccount />} />
          <Route path="/sign-up" element={<SignUp />} />
          <Route path="/sign-up/check-email" element={<CheckEmail />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
        </Route>
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/verify-email" element={<VerifyEmail />} />
        <Route path="/invitation" element={<Invitation />} />
        <Route element={<RequireSession />}>
          <Route index element={<Home />} />
          <Route element={<AccountLayout />}>
            <Route path="/welcome" element={<Welcome />} />
            <Route path="/settings" element={<SettingsLayout />}>
              <Route index element={<Navigate to="/settings/profile" replace />} />
              <Route path="profile" element={<ProfilePage />} />
              <Route path="password" element={<PasswordPage />} />
              <Route path="second-factor" element={<SecondFactorPage />} />
              <Route path="sign-in" element={<SignInMethodsPage />} />
              <Route path="sessions" element={<SessionsPage />} />
              <Route path="tokens" element={<TokensPage />} />
              <Route path="*" element={<NotFound />} />
            </Route>
            <Route path="/admin" element={<InstanceAdminLayout />}>
              <Route index element={<Navigate to="/admin/settings" replace />} />
              <Route path="settings" element={<InstanceSettingsPage />} />
              <Route path="email" element={<InstanceEmailPage />} />
              <Route path="sign-in" element={<InstanceProvidersPage />} />
              <Route path="organizations" element={<InstanceOrganizationsPage />} />
              <Route path="users" element={<InstanceUsersPage />} />
              <Route path="*" element={<NotFound />} />
            </Route>
          </Route>
          <Route path="/o/:org" element={<OrganizationLayout />}>
            <Route index element={<WorkspacesPage />} />
            <Route path="w/:workspace" element={<WorkspacePage />} />
            <Route path="approvals" element={<ApprovalsPage />} />
            <Route path="my" element={<MyBookingsPage />} />
            <Route path="inbox" element={<InboxPage />} />
            <Route path="bookings/:booking" element={<BookingPage />} />
            <Route path="series/:series" element={<SeriesPage />} />
            <Route path="settings" element={<SettingsLayout />}>
              <Route index element={<Navigate to="notifications" replace />} />
              <Route path="notifications" element={<NotificationsPage />} />
              <Route path="panels/:panel" element={<PanelPage />} />
              <Route path="*" element={<NotFound />} />
            </Route>
            <Route path="admin" element={<OrganizationAdminLayout />}>
              <Route index element={<Navigate to="organization" replace />} />
              <Route path="organization" element={<OrganizationPage />} />
              <Route path="members" element={<MembersPage />} />
              <Route path="groups" element={<GroupsPage />} />
              <Route path="groups/:group" element={<GroupPage />} />
              <Route path="roles" element={<RolesPage />} />
              <Route path="roles/:role" element={<RolePage />} />
              <Route path="assignments" element={<AssignmentsPage />} />
              <Route path="workspaces" element={<AdminWorkspacesPage />} />
              <Route path="workspaces/new" element={<NewWorkspacePage />} />
              <Route path="workspaces/:workspace" element={<AdminWorkspacePage />} />
              <Route path="resource-types" element={<ResourceTypesPage />} />
              <Route path="resource-types/new" element={<NewResourceTypePage />} />
              <Route path="resource-types/:type" element={<ResourceTypePage />} />
              <Route path="resources" element={<ResourcesPage />} />
              <Route path="resources/new" element={<NewResourcePage />} />
              <Route path="resources/:resource" element={<ResourcePage />} />
              <Route path="calendars" element={<CalendarsPage />} />
              <Route path="calendars/new" element={<NewCalendarPage />} />
              <Route path="calendars/:calendar" element={<CalendarPage />} />
              <Route path="webhooks" element={<WebhooksPage />} />
              <Route path="webhooks/new" element={<NewWebhookPage />} />
              <Route path="webhooks/:webhook" element={<WebhookPage />} />
              <Route path="plugins" element={<Placeholder label="app.admin.plugins" />} />
              <Route path="plugins/panels/:panel" element={<Placeholder label="app.admin.plugins" />} />
              <Route path="data" element={<Placeholder label="app.admin.data" />} />
              <Route path="*" element={<NotFound />} />
            </Route>
            <Route path="*" element={<NotFound />} />
          </Route>
        </Route>
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}

/** A part H1 section until its task (part H1 plan, Task 1): its title in the admin area. */
function Placeholder(props: { label: string }) {
  const { t } = useI18n();
  return <Page title={t(props.label)} />;
}
