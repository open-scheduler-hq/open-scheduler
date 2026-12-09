/**
 * @open-scheduler/elements: framework-free web components. Importing this module defines `<os-timeline>`, `<os-list>`,
 * `<os-booking-form>` and `<os-balances>` and puts the built-in UI plugins on the default registry; it needs a browser (it builds on
 * Bryntum Scheduler and Grid Community, peer dependencies).
 */
import { defaultRegistry } from '@open-scheduler/core';
import { csvUi } from './builtin/csv-ui';
import { icsUi } from './builtin/ics-ui';
import { OsBookingForm } from './form/os-booking-form';
import { OsBalances } from './os-balances';
import { OsList } from './os-list';
import { OsTimeline } from './os-timeline';

// The registry `<os-timeline>` reads, so a page that loads only this package (e.g. the standalone bundle) registers UI
// plugins where the element sees them (M4 spec §10).
export {
  type ActionContribution,
  type ApiClient,
  apiBaseUrl,
  type BarTextContribution,
  type BookingContext,
  type Contribution,
  createApiClient,
  createRegistry,
  createTranslator,
  type DialogAction,
  type DialogOptions,
  defaultRegistry,
  editorFor,
  type FieldEditor,
  type FieldEditorContext,
  type FieldEditorContribution,
  type Filter,
  type GroupBy,
  type LoadPluginUiOptions,
  type LoadPluginUiResult,
  loadPluginUi,
  loadServerPlugins,
  type MessagesContribution,
  mountSettingsPanel,
  type Point,
  type Points,
  pluginMessages,
  type Registry,
  type SettingsPanelContext,
  type SettingsPanelContribution,
  type ToastKind,
  type TooltipLine,
  type TooltipLinesContribution,
  type UiContext,
  type UiModuleFailure,
  type UiPlugin,
  type ViewContext,
} from '@open-scheduler/core';
export type {
  OsBalancesEventMap,
  OsBalancesEventName,
  OsBookingFormEventMap,
  OsBookingFormEventName,
  OsListEventMap,
  OsListEventName,
  OsTimelineEventMap,
  OsTimelineEventName,
} from './events';
export { type FormInit, FormModel, type FormModelOptions, type FormState, type SaveResult } from './form/model';
export type { FormDraft } from './form/options';
export { type FormContext, OsBookingForm } from './form/os-booking-form';
export type { ListOptions, ListStatus } from './list-options';
export type { HeaderSource, TimelineOptions, View } from './options';
export { BALANCES_ATTRIBUTES, OsBalances } from './os-balances';
export { OsList } from './os-list';
export { OsTimeline } from './os-timeline';
/** The built-in UI plugins, for a page with a registry of its own. */
export { csvUi, icsUi };

/** Defines the elements on `registry` unless they're defined already (e.g. by a second copy of this bundle). */
export function defineElements(registry: CustomElementRegistry = customElements): void {
  if (!registry.get('os-timeline')) registry.define('os-timeline', OsTimeline);
  if (!registry.get('os-list')) registry.define('os-list', OsList);
  if (!registry.get('os-booking-form')) registry.define('os-booking-form', OsBookingForm);
  if (!registry.get('os-balances')) registry.define('os-balances', OsBalances);
}

// The built-in UI plugins (M4 spec §11, §12.7): each shows only when the server has its plugin. A page replaces one
// by adding a contribution with the same id (`csv.export`, `ics.subscribe`).
defaultRegistry.use(csvUi);
defaultRegistry.use(icsUi);
defineElements();
