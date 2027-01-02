/**
 * What Gantt plans' pages read and send (M12 spec §4.3): the product as the reader sees it, a plan with its tasks and
 * links, and the requests of one plan, as its store (plan-store.ts) makes them. The server's shapes are used as they
 * are: every `end` is exclusive, `last_day` is what a day plan's people read.
 */
import type { ProductsClient } from '../../api/clients';
import { ORGANIZATION_HEADER } from '../../api/connection';
import { unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import { type ApiState, useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';

type Schemas = components['schemas'];

/** The product: the workspace whose stream tells of changes, the reader's account, the organization's day and zone. */
export type GanttOut = Schemas['GanttOut'];
/** What a plan says of itself. */
export type Plan = Schemas['PlanOut'];
export type ListedPlan = Schemas['PlanListed'];
export type PlanRole = Plan['own_role'];
export type Access = Plan['access'];
export type Task = Schemas['TaskOut'];
export type TaskLink = Schemas['LinkOut'];
/** A marked period: drawn behind the tasks, and moving none of them. */
export type Period = Schemas['PeriodOut'];
/** One step of a change, as `POST …/changes` takes it. */
export type Operation = Schemas['ChangeIn']['operations'][number];
export type ChangeNote = Schemas['ChangeNote'];
export type Undone = Schemas['UndoneOut'];
export type HistoryEntry = Schemas['HistoryEntry'];
export type Member = Schemas['PlanMemberOut'];

export type WholePlan = Schemas['PlanDetailOut'];
/** A plan that is open: the plan itself, with what it shows for its number fields. */
export type OpenPlan = Plan & Pick<WholePlan, 'totals'>;
export type Change = Schemas['ChangeOut'];
export type TakenBack = Schemas['TakenBackOut'];
export type TakeBack = Schemas['TakeBackIn'];

/** The plan's own fields with their totals, its statuses and its words (M12 spec §4.4). */
export type Settings = Schemas['PlanSettings'];
export type Status = Settings['statuses'][number];
export type TotalKind = Settings['totals'][string];
export type OwnWords = Settings['words'];
export type SettingsPatch = Schemas['SettingsPatch'];
/** What new settings would take from the tasks. */
export type SettingsLoss = Schemas['SettingsLossOut'];

/** What a new plan can start from: one of the product's own (`built_in`), or a plan the organization saved. */
export type PlanTemplate = Schemas['PlanTemplateOut'];

export const GANTT = 'products.gantt';
/** The event of a plan's change on the workspace's stream; its subject is the plan. */
export const PLAN_CHANGED = 'products.gantt_plan_changed';

export const PLANS = '/v1/plugins/products/gantt/plans';
export const ONE_PLAN = '/v1/plugins/products/gantt/plans/{plan_id}';

/** The requests that a plan's store makes. */
export interface PlanApi {
  read(signal: AbortSignal): Promise<WholePlan>;
  /** What changed after `revision`. */
  since(revision: number, signal: AbortSignal): Promise<Change>;
  change(body: Schemas['ChangeIn'], signal: AbortSignal): Promise<Change>;
  /** Sent again after a lost answer, it changes nothing more. */
  settings(body: SettingsPatch, signal: AbortSignal): Promise<Change>;
  /** `id`: a new one for each, the same when it's sent again. `skip`: a change that couldn't be taken back. */
  undo(body: TakeBack, signal: AbortSignal): Promise<TakenBack>;
  redo(body: TakeBack, signal: AbortSignal): Promise<TakenBack>;
}

/** In `organization`, whichever the page is in by the time a request goes out: what waits may outlast the page. */
export function planApi(products: ProductsClient, id: string, organization: string | null): PlanApi {
  const path = { plan_id: id };
  const headers = organization === null ? {} : { [ORGANIZATION_HEADER]: organization };
  return {
    read: (signal) => unwrap(products.GET(ONE_PLAN, { params: { path }, headers, signal })),
    since: (since, signal) =>
      unwrap(products.GET(`${ONE_PLAN}/changes`, { params: { path, query: { since } }, headers, signal })),
    change: (body, signal) => unwrap(products.POST(`${ONE_PLAN}/changes`, { params: { path }, headers, body, signal })),
    settings: async (body, signal) =>
      (await unwrap(products.PATCH(`${ONE_PLAN}/settings`, { params: { path }, headers, body, signal }))) as Change,
    undo: (body, signal) => unwrap(products.POST(`${ONE_PLAN}/undo`, { params: { path }, headers, body, signal })),
    redo: (body, signal) => unwrap(products.POST(`${ONE_PLAN}/redo`, { params: { path }, headers, body, signal })),
  };
}

/** The product as the signed-in person sees it. */
export function useGantt(organization: string, workspace: string): ApiState<GanttOut> {
  const { products } = useClients();
  return useApi(
    (signal) => unwrap(products.GET('/v1/plugins/products/gantt', { signal })),
    [products, organization, workspace],
  );
}

/** The empty plan among the templates. */
export const BLANK = 'blank';

/** What plans can start from, the product's own first, for those who may make plans. */
export function useTemplates(workspace: string): ApiState<PlanTemplate[]> {
  const { products } = useClients();
  const { language } = useI18n();
  return useApi(
    async (signal) => {
      const params = { query: { workspace_id: workspace, language } };
      return (await unwrap(products.GET('/v1/plugins/products/gantt/plan-templates', { params, signal }))).items;
    },
    [products, workspace, language],
  );
}

/** Whether `role` may change tasks and links. */
export const mayEdit = (role: PlanRole): boolean => role !== 'viewer';

/** A new random id (a UUID). `crypto.randomUUID` isn't there on a page without https, as many run it at home. */
export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}
