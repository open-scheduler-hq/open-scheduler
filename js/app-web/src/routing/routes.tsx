/** The app's routes (M7 spec §9.2). */

import { Fragment, type ReactNode } from 'react';
import { Navigate, Route, Routes, useParams } from 'react-router';
import { AssignmentsPage } from '../admin/assignments';
import { BlockedPeriodPage, BlockedPeriodsPage, NewBlockedPeriodPage } from '../admin/blocked-periods';
import { BookingTypePage, BookingTypesPage, NewBookingTypePage } from '../admin/booking-types';
import { CalendarPage, CalendarsPage, NewCalendarPage } from '../admin/calendars';
import { DataPage } from '../admin/data';
import { GroupPage } from '../admin/group';
import { GroupsPage } from '../admin/groups';
import { InstanceAiPage } from '../admin/instance-ai';
import { InstanceEmailPage } from '../admin/instance-email';
import { InstanceOrganizationsPage } from '../admin/instance-organizations';
import { InstanceProvidersPage } from '../admin/instance-providers';
import { InstanceSettingsPage } from '../admin/instance-settings';
import { InstanceUsersPage } from '../admin/instance-users';
import { AdminIndex, InstanceAdminLayout, OrganizationAdminLayout, TenantOnly } from '../admin/layout';
import { MembersPage } from '../admin/members';
import { NewWorkspacePage } from '../admin/new-workspace';
import { OrganizationPage } from '../admin/organization';
import { OrganizationAiPage } from '../admin/organization-ai';
import { AdminPluginsPage, TenantPanelPage } from '../admin/plugins';
import { AdminProductsPage } from '../admin/products';
import { QrSheetPage } from '../admin/qr-sheet';
import { NewQuotaPage, QuotaPage, QuotasPage } from '../admin/quotas';
import { NewResourceTypePage, ResourceTypePage, ResourceTypesPage } from '../admin/resource-types';
import { NewResourcePage, ResourcePage, ResourcesPage } from '../admin/resources';
import { RolePage } from '../admin/role';
import { RolesPage } from '../admin/roles';
import { TreePage } from '../admin/tree';
import { NewWebhookPage, WebhookPage, WebhooksPage } from '../admin/webhooks';
import { WorkspaceAssignmentsPage } from '../admin/workspace-assignments';
import { WorkspaceDataPage } from '../admin/workspace-data';
import { WorkspaceAdminLayout } from '../admin/workspace-layout';
import { WorkspacePanelPage } from '../admin/workspace-panel';
import { WorkspaceSettingsPage } from '../admin/workspace-settings';
import { AdminWorkspacesPage } from '../admin/workspaces';
import { ApprovalsPage } from '../pages/approvals';
import { BookingPage } from '../pages/booking';
import { ForgotPassword } from '../pages/forgot-password';
import { InboxPage } from '../pages/inbox';
import { Invitation } from '../pages/invitation';
import { LinkAccount } from '../pages/link';
import { MyBookingsPage } from '../pages/my-bookings';
import { NotFound } from '../pages/not-found';
import { ResetPassword } from '../pages/reset-password';
import { ResourcePermalinkPage } from '../pages/resource';
import { SecondFactor } from '../pages/second-factor';
import { SeriesPage } from '../pages/series';
import { Setup } from '../pages/setup';
import { SignIn } from '../pages/sign-in';
import { CheckEmail, SignUp } from '../pages/sign-up';
import { VerifyEmail } from '../pages/verify-email';
import { Welcome } from '../pages/welcome';
import { WorkspacesPage } from '../pages/workspaces';
import { ImportPage } from '../people/import-page';
import { ListsPage } from '../people/lists-page';
import { LocationsPage } from '../people/locations-page';
import { NewPersonPage } from '../people/new-person';
import { PeoplePage } from '../people/people-page';
import { PersonPage } from '../people/person-page';
import { BUILTIN_BASES } from '../products/addresses';
import { Landing, ProductRoute, WorkspaceRoute } from '../products/product-page';
import { SettingsLayout } from '../settings/layout';
import { NotificationsPage } from '../settings/notifications';
import { PanelPage } from '../settings/panel';
import { PasswordPage } from '../settings/password';
import { ProfilePage } from '../settings/profile';
import { SecondFactorPage } from '../settings/second-factor';
import { SessionsPage } from '../settings/sessions';
import { SignInMethodsPage } from '../settings/sign-in';
import { SubstitutesPage } from '../settings/substitutes';
import { TokensPage } from '../settings/tokens';
import { StartPage } from '../setup/start';
import { OutsideFrame } from '../shell/frame';
import { AccountLayout, Home, OrganizationLayout, RequireSession, RequireStatus, SignedOutOnly } from './guards';

/** An organization section, for the organization's admins only. */
function tenant(page: ReactNode) {
  return <TenantOnly>{page}</TenantOnly>;
}

/**
 * An item's page drawn afresh for each item: React Router keeps a route's element when only its
 * parameter changes, which would carry one item's state, such as a secret shown once, onto the next item's page.
 */
function PerItem(props: { param: string; page: ReactNode }) {
  const params = useParams();
  return <Fragment key={params[props.param]}>{props.page}</Fragment>;
}

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<RequireStatus />}>
        <Route element={<OutsideFrame />}>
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
          <Route path="*" element={<NotFound />} />
        </Route>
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
              <Route path="ai" element={<InstanceAiPage />} />
              <Route path="sign-in" element={<InstanceProvidersPage />} />
              <Route path="organizations" element={<InstanceOrganizationsPage />} />
              <Route path="users" element={<InstanceUsersPage />} />
              <Route path="*" element={<NotFound />} />
            </Route>
          </Route>
          <Route path="/o/:org" element={<OrganizationLayout />}>
            <Route index element={<Landing />} />
            <Route path="workspaces" element={<WorkspacesPage />} />
            <Route path="w/:workspace" element={<WorkspaceRoute />} />
            <Route path="p/:product/*" element={<ProductRoute />} />
            {Object.values(BUILTIN_BASES).map((base) => (
              <Route key={base} path={`${base}/*`} element={<ProductRoute base={base} />} />
            ))}
            <Route path="start" element={<StartPage />} />
            <Route path="people" element={<PeoplePage />} />
            <Route path="people/new" element={<NewPersonPage />} />
            <Route path="people/import" element={<ImportPage />} />
            <Route path="people/lists" element={<ListsPage />} />
            <Route path="people/:person" element={<PersonPage />} />
            <Route path="locations" element={<LocationsPage />} />
            <Route path="approvals" element={<ApprovalsPage />} />
            <Route path="my" element={<MyBookingsPage />} />
            <Route path="inbox" element={<InboxPage />} />
            <Route path="bookings/:booking" element={<BookingPage />} />
            <Route path="r/:resource" element={<ResourcePermalinkPage />} />
            <Route path="series/:series" element={<SeriesPage />} />
            <Route path="settings" element={<SettingsLayout />}>
              <Route index element={<Navigate to="notifications" replace />} />
              <Route path="notifications" element={<NotificationsPage />} />
              <Route path="substitutes" element={<SubstitutesPage />} />
              <Route path="panels/:panel" element={<PanelPage />} />
              <Route path="*" element={<NotFound />} />
            </Route>
            <Route path="admin" element={<OrganizationAdminLayout />}>
              <Route index element={<AdminIndex />} />
              <Route path="organization" element={tenant(<OrganizationPage />)} />
              <Route path="ai" element={tenant(<OrganizationAiPage />)} />
              <Route path="members" element={tenant(<MembersPage />)} />
              <Route path="groups" element={tenant(<GroupsPage />)} />
              <Route path="groups/:group" element={tenant(<GroupPage />)} />
              <Route path="roles" element={tenant(<RolesPage />)} />
              <Route path="roles/:role" element={tenant(<RolePage />)} />
              <Route path="assignments" element={tenant(<AssignmentsPage />)} />
              <Route path="advanced" element={<Navigate to="workspaces" replace />} />
              <Route path="products" element={tenant(<AdminProductsPage />)} />
              <Route path="advanced/workspaces" element={<AdminWorkspacesPage />} />
              <Route path="advanced/workspaces/new" element={tenant(<NewWorkspacePage />)} />
              <Route
                path="advanced/workspaces/:workspace"
                element={<PerItem param="workspace" page={<WorkspaceAdminLayout />} />}
              >
                <Route index element={<WorkspaceSettingsPage />} />
                <Route path="tree" element={<TreePage />} />
                <Route path="booking-types" element={<BookingTypesPage />} />
                <Route path="booking-types/new" element={<NewBookingTypePage />} />
                <Route path="booking-types/:type" element={<PerItem param="type" page={<BookingTypePage />} />} />
                <Route path="quotas" element={<QuotasPage />} />
                <Route path="quotas/new" element={<NewQuotaPage />} />
                <Route path="quotas/:quota" element={<PerItem param="quota" page={<QuotaPage />} />} />
                <Route path="blocked-periods" element={<BlockedPeriodsPage />} />
                <Route path="blocked-periods/new" element={<NewBlockedPeriodPage />} />
                <Route
                  path="blocked-periods/:period"
                  element={<PerItem param="period" page={<BlockedPeriodPage />} />}
                />
                <Route path="assignments" element={<WorkspaceAssignmentsPage />} />
                <Route path="data" element={<WorkspaceDataPage />} />
                <Route path="qr" element={<QrSheetPage />} />
                <Route path="panels/:panel" element={<PerItem param="panel" page={<WorkspacePanelPage />} />} />
                <Route path="*" element={<NotFound />} />
              </Route>
              <Route path="advanced/resource-types" element={tenant(<ResourceTypesPage />)} />
              <Route path="advanced/resource-types/new" element={tenant(<NewResourceTypePage />)} />
              <Route
                path="advanced/resource-types/:type"
                element={tenant(<PerItem param="type" page={<ResourceTypePage />} />)}
              />
              <Route path="advanced/resources" element={tenant(<ResourcesPage />)} />
              <Route path="advanced/resources/new" element={tenant(<NewResourcePage />)} />
              <Route
                path="advanced/resources/:resource"
                element={tenant(<PerItem param="resource" page={<ResourcePage />} />)}
              />
              <Route path="advanced/calendars" element={tenant(<CalendarsPage />)} />
              <Route path="advanced/calendars/new" element={tenant(<NewCalendarPage />)} />
              <Route
                path="advanced/calendars/:calendar"
                element={tenant(<PerItem param="calendar" page={<CalendarPage />} />)}
              />
              <Route path="webhooks" element={tenant(<WebhooksPage />)} />
              <Route path="webhooks/new" element={tenant(<NewWebhookPage />)} />
              <Route path="webhooks/:webhook" element={tenant(<PerItem param="webhook" page={<WebhookPage />} />)} />
              <Route path="plugins" element={tenant(<AdminPluginsPage />)} />
              <Route
                path="plugins/panels/:panel"
                element={tenant(<PerItem param="panel" page={<TenantPanelPage />} />)}
              />
              <Route path="data" element={tenant(<DataPage />)} />
              <Route path="*" element={<NotFound />} />
            </Route>
            <Route path="*" element={<NotFound />} />
          </Route>
        </Route>
      </Route>
    </Routes>
  );
}
