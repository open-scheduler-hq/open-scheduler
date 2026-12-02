/** Names for the generated API types (from `openapi.json`, see `just gen-client`). */
import type { components } from './schema';

export type Schemas = components['schemas'];

export type Workspace = Schemas['WorkspaceOut'];
export type ResourceType = Schemas['ResourceTypeOut'];
export type Resource = Schemas['ResourceOut'];
export type TreeNode = Schemas['NodeOut'];
export type BookingType = Schemas['BookingTypeOut'];
export type Booking = Schemas['BookingOut'];
export type BookingWrite = Schemas['BookingWrite'];
export type BookingInput = Schemas['BookingIn'];
export type BookingPatch = Schemas['BookingPatch'];
export type Allocation = Schemas['AllocationOut'];
export type BusyBlock = Schemas['BusyBlock'];
export type Timeline = Schemas['TimelineOut'];
export type Warning = Schemas['WarningOut'];
export type Problem = Schemas['Problem'];
export type ProblemItem = Schemas['ProblemItem'];
