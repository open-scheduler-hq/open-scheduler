/** Names for the generated API types (from `openapi.json`, see `just gen-client`). */
import type { components } from './schema';

export type Schemas = components['schemas'];

export type Workspace = Schemas['WorkspaceOut'];
export type ResourceType = Schemas['ResourceTypeOut'];
export type Resource = Schemas['ResourceOut'];
export type TreeNode = Schemas['NodeOut'];
export type BookingType = Schemas['BookingTypeOut'];
export type FieldDef = Schemas['FieldDef'];
export type BookingRule = BookingType['rules'][number];
export type Granularity = BookingType['granularity'];
export type Booking = Schemas['BookingOut'];
export type BookingWrite = Schemas['BookingWrite'];
export type BookingInput = Schemas['BookingIn'];
export type BookingPatch = Schemas['BookingPatch'];
export type Series = Schemas['SeriesOut'];
export type SeriesWrite = Schemas['SeriesWrite'];
export type SeriesInput = Schemas['SeriesIn'];
export type SeriesPatch = Schemas['SeriesPatch'];
export type RejectedOccurrence = Schemas['RejectedOccurrence'];
export type Allocation = Schemas['AllocationOut'];
export type BusyBlock = Schemas['BusyBlock'];
export type Calendar = Schemas['CalendarOut'];
export type WorkingTime = Schemas['WorkingTimeOut'];
export type NonWorking = Schemas['NonWorkingOut'];
export type BlockedPeriod = Schemas['BlockedPeriodOut'];
export type Timeline = Schemas['TimelineOut'];
/** A workspace's utilization, bucket by bucket (M5 spec §13.3). */
export type Utilization = Schemas['UtilizationOut'];
/** One resource in one bucket: hours present, available and booked, and their ratio. */
export type UtilizationValue = Schemas['UtilizationValueOut'];
/** A person as the host's `get_user` names them (M5 spec §12.5). */
export type User = Schemas['UserOut'];
/** A group as the host's `get_groups` names it (M8 spec §2.1). */
export type Group = Schemas['GroupOut'];
/** The tree's resources a type's `allowed_users` rules would refuse a user (M8 spec §2.5). */
export type AllowedResources = Schemas['AllowedResourcesOut'];
export type RefusedResource = Schemas['RefusedResource'];
export type PrivateBooking = Schemas['PrivateBookingOut'];
export type OtherBookingType = Schemas['OtherBookingTypeOut'];
export type OtherWorkspace = Schemas['OtherWorkspaceOut'];
/** What the user may do in a workspace (M3 spec §3.8). */
export type WorkspaceAction = Timeline['actions'][number];
/** What the user may do with a booking; `approve` covers declining (M3 spec §3.8). */
export type BookingAction = Timeline['allowed'][string][number];
/** What the user may do with a series (M5 spec §7.1), asked on its template. */
export type SeriesAction = Timeline['series_allowed'][string][number];
export type Warning = Schemas['WarningOut'];
/** A quota (M2 spec §6): how much bookings of some types may use per period. */
export type Quota = Schemas['QuotaOut'];
/** A subject's balance of a quota for one period (M2 spec §6.5; M8 spec §4.3: `allowance_full` before pro-rating). */
export type Balance = Schemas['BalanceOut'];
/** A bridge-day suggestion (M8 spec §4.6). */
export type BridgeDay = Schemas['BridgeOut'];
/** What a booking uses of a quota for one subject in one period; a write's and a dry run's `usage` (M5 spec §3.5). */
export type Usage = Schemas['UsageOut'];
/** One message of a workspace's stream (M3 spec §6.2). */
export type LiveOps = Schemas['LiveOps'];
/** One change in a message of a workspace's stream: what to put on the timeline, take off, or load again. */
export type LiveOp = LiveOps['ops'][number];
/** A plugin's own event on a workspace's stream (M12 spec §4.7): its type, what it's about, ids and numbers. */
export type LivePluginOp = Schemas['LivePluginOp'];
export type Problem = Schemas['Problem'];
export type ProblemItem = Schemas['ProblemItem'];
