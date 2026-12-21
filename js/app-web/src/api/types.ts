/** The app's API types, from its OpenAPI document (`app-schema.ts`, written by `just gen-client`). */
import type { components } from './app-schema';

type Schemas = components['schemas'];

export type StatusOut = Schemas['StatusOut'];
export type SessionOut = Schemas['SessionOut'];
export type UserOut = Schemas['UserOut'];
export type OrganizationOut = Schemas['OrganizationOut'];
export type PreferencesOut = Schemas['PreferencesOut'];

// The admin screens' (part G).
export type OrganizationAdminOut = Schemas['OrganizationAdminOut'];
export type GroupOut = Schemas['GroupOut'];
export type MemberOut = Schemas['MemberOut'];
export type InvitationAdminOut = Schemas['InvitationAdminOut'];
export type PersonOut = Schemas['PersonOut'];
export type InstanceOut = Schemas['InstanceOut'];
export type InstancePatchIn = Schemas['InstancePatchIn'];
export type SmtpOut = Schemas['SmtpOut'];
export type OidcProviderOut = Schemas['OidcProviderOut'];
export type InstanceOrganizationOut = Schemas['InstanceOrganizationOut'];
export type InstanceUserOut = Schemas['InstanceUserOut'];

// The AI settings' (M9 part A): the instance's from the app's document, the organization's from the plugin's.
export type InstanceAiOut = Schemas['InstanceAiOut'];
export type InstanceAiIn = Schemas['InstanceAiIn'];
export type InstanceAiUseOut = Schemas['InstanceAiUseOut'];
export type AiTestOut = Schemas['AiTestOut'];
type Ai = import('./ai-schema').components['schemas'];
export type AiSettingsOut = Ai['OrganizationSettings'];
export type AiSettingsIn = Ai['OrganizationSettingsIn'];
export type AiMonthUseOut = Ai['MonthUseOut'];
export type AiProviderKind = NonNullable<AiSettingsOut['provider']>;
// The AI workspace setup's (M9 part B).
export type AiStatusOut = Ai['Status'];
export type AiSetupOut = Ai['SetupOut'];

// People and Locations (M10 spec §4), from the products plugin's document. `Person` is a person in People; the app's
// `PersonOut` above is an account.
type Products = import('./products-schema').components['schemas'];
export type Person = Products['PersonOut'];
export type PersonPage = Products['PersonPage'];
export type PersonIn = Products['PersonIn'];
export type PersonPatch = Products['PersonPatch'];
export type LocationOut = Products['LocationOut'];
export type LocationIn = Products['LocationIn'];
export type LocationPatch = Products['LocationPatch'];
export type DirectoryOut = Products['DirectoryOut'];
export type PeopleCheckOut = Products['PeopleCheckOut'];
export type PeopleImportOut = Products['ResourceImportOut'];
export type PeopleInvitationOut = Schemas['PeopleInvitationOut'];
export type PeopleInvitationsOut = Schemas['PeopleInvitationsOut'];
// Equipment & rooms (M10 spec §6), from the products plugin's document.
export type EquipmentOut = Products['EquipmentOut'];
export type EquipmentCategoryOut = Products['CategoryOut'];

// The library's types the admin screens for scheduling data use (part H1), from core's OpenAPI types.
type Library = import('@open-scheduler/core').Schemas;
export type WorkspaceOut = Library['WorkspaceOut'];
export type ResourceTypeOut = Library['ResourceTypeOut'];
export type ResourceOut = Library['ResourceOut'];
export type CalendarOut = Library['CalendarOut'];
export type CalendarIn = Library['CalendarIn'];
export type CalendarPatch = Library['CalendarPatch'];
export type WeekPatternIn = Library['WeekPatternIn'];
export type WorkingTimeOut = Library['WorkingTimeOut'];
export type WebhookOut = Library['WebhookOut'];
export type EventTypeOut = Library['EventTypeOut'];
export type PluginOut = Library['PluginOut'];
export type HolidayRegionIn = Library['HolidayRegionIn'];
export type CalendarExceptionIn = Library['CalendarExceptionIn'];
export type HolidayCountryDetail = Library['HolidayCountryDetail'];
export type TemplateSummaryOut = Library['TemplateSummaryOut'];
export type TemplateAppliedOut = Library['TemplateAppliedOut'];
export type TemplateDescriptionOut = Library['TemplateDescriptionOut'];
export type TemplateWarningOut = Library['TemplateWarningOut'];
export type TemplatePreviewOut = Library['TemplatePreviewOut'];
export type PreviewNodeOut = Library['PreviewNodeOut'];
export type PreviewRuleOut = Library['PreviewRuleOut'];

// A workspace's (part H2).
export type NodeOut = Library['NodeOut'];
export type NodeIn = Library['NodeIn'];
export type NodePatch = Library['NodePatch'];
export type BookingTypeOut = Library['BookingTypeOut'];
export type BookingTypeIn = Library['BookingTypeIn'];
export type BookingTypePatch = Library['BookingTypePatch'];
export type QuotaOut = Library['QuotaOut'];
export type QuotaIn = Library['QuotaIn'];
export type QuotaPatch = Library['QuotaPatch'];
export type BalanceOut = Library['BalanceOut'];
export type BlockedPeriodOut = Library['BlockedPeriodOut'];
export type BlockedPeriodIn = Library['BlockedPeriodIn'];
export type BlockedPeriodPatch = Library['BlockedPeriodPatch'];
export type AiProposeOut = Ai['ProposeOut'];
// An assistant's proposals (M9 part D).
export type AiProposalOut = Ai['ProposalOut'];
export type AiProposalSummary = Ai['ProposalSummary'];

// The products' (M10 spec §2.3, §8).
export type ProductStateOut = Schemas['ProductStateOut'];
export type ProductPageOut = Schemas['ProductPageOut'];
export type WizardQuestionOut = Schemas['WizardQuestionOut'];
export type SampleOrganizationOut = Schemas['SampleOrganizationOut'];
