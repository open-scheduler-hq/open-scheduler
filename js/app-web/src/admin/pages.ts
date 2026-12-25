/**
 * The administration's pages, for the routes: each area's script comes when one of its pages is opened, since most
 * people never open one (routing/on-demand.tsx). The areas' menus (admin/layout.tsx) are part of the app itself.
 */
import { pagesOf } from '../routing/on-demand';

const organization = pagesOf(() => import('./areas/organization'));
const scheduling = pagesOf(() => import('./areas/scheduling'));
const instance = pagesOf(() => import('./areas/instance'));

export const AdminPluginsPage = organization((pages) => pages.AdminPluginsPage);
export const AdminProductsPage = organization((pages) => pages.AdminProductsPage);
export const AssignmentsPage = organization((pages) => pages.AssignmentsPage);
export const DataPage = organization((pages) => pages.DataPage);
export const GroupPage = organization((pages) => pages.GroupPage);
export const GroupsPage = organization((pages) => pages.GroupsPage);
export const MembersPage = organization((pages) => pages.MembersPage);
export const NewWebhookPage = organization((pages) => pages.NewWebhookPage);
export const OrganizationAiPage = organization((pages) => pages.OrganizationAiPage);
export const OrganizationPage = organization((pages) => pages.OrganizationPage);
export const RolePage = organization((pages) => pages.RolePage);
export const RolesPage = organization((pages) => pages.RolesPage);
export const TenantPanelPage = organization((pages) => pages.TenantPanelPage);
export const WebhookPage = organization((pages) => pages.WebhookPage);
export const WebhooksPage = organization((pages) => pages.WebhooksPage);

export const AdminWorkspacesPage = scheduling((pages) => pages.AdminWorkspacesPage);
export const BlockedPeriodPage = scheduling((pages) => pages.BlockedPeriodPage);
export const BlockedPeriodsPage = scheduling((pages) => pages.BlockedPeriodsPage);
export const BookingTypePage = scheduling((pages) => pages.BookingTypePage);
export const BookingTypesPage = scheduling((pages) => pages.BookingTypesPage);
export const CalendarPage = scheduling((pages) => pages.CalendarPage);
export const CalendarsPage = scheduling((pages) => pages.CalendarsPage);
export const NewBlockedPeriodPage = scheduling((pages) => pages.NewBlockedPeriodPage);
export const NewBookingTypePage = scheduling((pages) => pages.NewBookingTypePage);
export const NewCalendarPage = scheduling((pages) => pages.NewCalendarPage);
export const NewQuotaPage = scheduling((pages) => pages.NewQuotaPage);
export const NewResourcePage = scheduling((pages) => pages.NewResourcePage);
export const NewResourceTypePage = scheduling((pages) => pages.NewResourceTypePage);
export const NewWorkspacePage = scheduling((pages) => pages.NewWorkspacePage);
export const QrSheetPage = scheduling((pages) => pages.QrSheetPage);
export const QuotaPage = scheduling((pages) => pages.QuotaPage);
export const QuotasPage = scheduling((pages) => pages.QuotasPage);
export const ResourcePage = scheduling((pages) => pages.ResourcePage);
export const ResourceTypePage = scheduling((pages) => pages.ResourceTypePage);
export const ResourceTypesPage = scheduling((pages) => pages.ResourceTypesPage);
export const ResourcesPage = scheduling((pages) => pages.ResourcesPage);
export const TreePage = scheduling((pages) => pages.TreePage);
export const WorkspaceAdminLayout = scheduling((pages) => pages.WorkspaceAdminLayout);
export const WorkspaceAssignmentsPage = scheduling((pages) => pages.WorkspaceAssignmentsPage);
export const WorkspaceDataPage = scheduling((pages) => pages.WorkspaceDataPage);
export const WorkspacePanelPage = scheduling((pages) => pages.WorkspacePanelPage);
export const WorkspaceSettingsPage = scheduling((pages) => pages.WorkspaceSettingsPage);

export const InstanceAiPage = instance((pages) => pages.InstanceAiPage);
export const InstanceEmailPage = instance((pages) => pages.InstanceEmailPage);
export const InstanceOrganizationsPage = instance((pages) => pages.InstanceOrganizationsPage);
export const InstanceProvidersPage = instance((pages) => pages.InstanceProvidersPage);
export const InstanceSettingsPage = instance((pages) => pages.InstanceSettingsPage);
export const InstanceUsersPage = instance((pages) => pages.InstanceUsersPage);
