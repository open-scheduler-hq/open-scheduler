/** The app's API types, from its OpenAPI document (`app-schema.ts`, written by `just gen-client`). */
import type { components } from './app-schema';

type Schemas = components['schemas'];

export type StatusOut = Schemas['StatusOut'];
export type SessionOut = Schemas['SessionOut'];
export type UserOut = Schemas['UserOut'];
export type OrganizationOut = Schemas['OrganizationOut'];
export type PreferencesOut = Schemas['PreferencesOut'];
