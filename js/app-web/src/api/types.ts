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
