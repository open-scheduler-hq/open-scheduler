/**
 * UI plugins (M4 spec §10): contributions to named points, which components such as `<os-timeline>` read. A UI plugin
 * is `{name, register(registry, context?)}`; `registry.use(plugin)` lets it add its contributions, and `loadPluginUi`
 * loads those the server's plugins ship (M7 spec §3.1). A contribution that requires
 * a server plugin shows only when `GET /v1/plugins` lists that plugin. New points extend `Points` (declaration
 * merging), with no change here.
 */
import type { ApiClient } from '../api/client';
import type { Booking, BookingAction, BookingType, FieldDef, Resource, Workspace, WorkspaceAction } from '../api/types';
import type { Translator } from '../i18n';

export interface Contribution {
  /** Unique per point: adding the same id again replaces the contribution in its place. */
  readonly id: string;
  /** The UI plugin that added it. */
  readonly plugin: string;
  /** A server plugin's name: the contribution shows only when `GET /v1/plugins` lists it. */
  readonly requires?: string;
}

/** Texts for a locale (`en`, `de`), keyed by message code; ICU messages like the core's. */
export interface MessagesContribution extends Contribution {
  readonly locale: string;
  readonly entries: Readonly<Record<string, string>>;
}

/** A second line on a booking's bar: plain text, which the component escapes; the first that returns text wins. */
export interface BarTextContribution extends Contribution {
  render(ctx: BookingContext): string | null | undefined;
}

/**
 * A booking's name on its bar, in place of its type's (a room's bookings say what they're for, M10 spec §6.3): plain
 * text, which the component escapes; the first that returns text wins, and with none the type names it.
 */
export interface BarNameContribution extends Contribution {
  render(ctx: BookingContext): string | null | undefined;
}

/**
 * A few words under a resource's name in the timeline's rows, such as that it is no longer offered (M10 spec §6.3):
 * plain text, which the component escapes; the first that returns text wins.
 */
export interface ResourceNoteContribution extends Contribution {
  render(ctx: ResourceContext): string | null | undefined;
}

/** A tooltip line: a label and a value, both plain text. */
export type TooltipLine = readonly [label: string, value: string];

export interface TooltipLinesContribution extends Contribution {
  render(ctx: BookingContext): readonly TooltipLine[];
}

/** An item in a menu or a button: `label` is a message key, so the text follows the locale. */
export interface ActionContribution<C> extends Contribution {
  readonly label: string;
  /** Whether to offer the action here; without it, always. */
  visible?(ctx: C): boolean;
  run(ctx: C): void | Promise<void>;
}

/** What a field editor gets besides its field: the form's language, and whether it may change the value. */
export interface FieldEditorContext {
  readonly locale: string;
  readonly translator: Translator;
  /** The translator's `t`: a message in the form's language. */
  t(code: string, params?: Readonly<Record<string, unknown>>): string;
  readonly readOnly: boolean;
}

/** An editor for one field of a booking, which the form shows (M5 spec §5.1). */
export interface FieldEditor {
  /** What the form shows. */
  readonly element: HTMLElement;
  /** The field's JSON value: what the form loads, and what it sends. */
  value: unknown;
  focus(): void;
  /** Calls `listener` whenever the user changes the value. */
  onChange(listener: () => void): void;
  /** Called when the form drops the editor. */
  destroy?(): void;
}

/** A field type's editor: the last one added for a type is used (M5 spec §5.1). */
export interface FieldEditorContribution extends Contribution {
  /** The field type it edits, such as `demo.ticket`. */
  readonly type: string;
  create(field: FieldDef, context: FieldEditorContext): FieldEditor;
}

/**
 * What a UI plugin's `register` gets when `loadPluginUi` loads it (M7 spec §3.1). `register` runs once per registry:
 * after a language change, its translator and locale are still the first load's. Contributions take the language
 * from the context they're given when they run.
 */
export interface UiContext {
  readonly client: ApiClient;
  readonly translator: Translator;
  /** The locale the page asked for, such as `de-AT`. */
  readonly locale: string;
}

/** What a settings panel gets when it's mounted: a workspace's panel also gets the workspace. */
export interface SettingsPanelContext extends UiContext {
  readonly workspaceId?: string;
  /**
   * Of a host that changes what the panel shows itself, beside it: `read` is called after each such change, to read it
   * again. Answers a function that stops it, for the panel's cleanup.
   */
  onReload?(read: () => void | Promise<void>): () => void;
}

/**
 * A panel of a settings screen (M7 spec §3.2): the host picks the panels of a scope and mounts each with
 * `mountSettingsPanel`. The panel builds its own content in `element`; what `mount` answers is called once, at
 * unmount.
 */
export interface SettingsPanelContribution extends Contribution {
  /** Which settings it belongs to: the tenant's, a workspace's, or the user's own. */
  readonly scope: 'tenant' | 'workspace' | 'user';
  /** A message key, so the title follows the locale; a plain string shows as it is. */
  readonly title: string;
  // biome-ignore lint/suspicious/noConfusingVoidType: a panel written as `mount(el) { … }` returns void, which must fit
  mount(element: HTMLElement, context: SettingsPanelContext): void | (() => void);
}

/**
 * The points of M4 (spec §10.2), M5 (`fieldEditors`, M5 spec §5.1), M7 (`settingsPanels`, M7 spec §3.2) and M10
 * (`barName` and `resourceNote`, M10 spec §6.3).
 */
export interface Points {
  messages: MessagesContribution;
  barText: BarTextContribution;
  barName: BarNameContribution;
  resourceNote: ResourceNoteContribution;
  tooltipLines: TooltipLinesContribution;
  bookingActions: ActionContribution<BookingContext>;
  toolbarActions: ActionContribution<ViewContext>;
  fieldEditors: FieldEditorContribution;
  settingsPanels: SettingsPanelContribution;
}

export type Point = keyof Points;

export interface DialogAction {
  /** What the dialog answers when this button closes it. */
  readonly id: string;
  /** The button's text, already in the user's language (e.g. from `ctx.t`). */
  readonly text: string;
  /** The form's submit button, which Enter in a field presses. */
  readonly primary?: boolean;
  /** Has the focus when the dialog opens, so that Enter presses it; without one, the first field or button has. */
  readonly focused?: boolean;
}

export interface DialogOptions {
  /** Plain text. */
  readonly title: string;
  /** Strings go in as text; nodes, which the plugin built, as they are. */
  readonly body?: string | Node | readonly (string | Node)[];
  readonly actions: readonly DialogAction[];
}

export type ToastKind = 'info' | 'warning' | 'error';

/** What a contribution about the view gets: the workspace, the range shown, and the component's helpers. */
export interface ViewContext {
  readonly workspaceId: string;
  /** The workspace as the timeline last loaded it; undefined before the first load. */
  readonly workspace: Workspace | undefined;
  /** What the user may do in the workspace, from the last load (M3 spec §3.8): `book`, `admin`. */
  readonly actions: readonly WorkspaceAction[];
  /**
   * The range shown, as the instants it starts and ends at: the whole period the toolbar names, however little of it
   * is on screen, and what is on screen beyond it. December in a Berlin workspace starts at Berlin's midnight whatever
   * the browser's zone, so `toISOString()` gives what the API expects. Null in a view that has no range: the approvals
   * inbox, which lists requests at any date. An action about the range hides there (`visible`).
   */
  readonly range: { readonly start: Date; readonly end: Date } | null;
  readonly client: ApiClient;
  readonly translator: Translator;
  /** The translator's `t`: a message in the component's language. */
  t(code: string, params?: Readonly<Record<string, unknown>>): string;
  toast(message: string, kind?: ToastKind): void;
  /** A modal dialog; answers the id of the action that closed it, or null when the user dismissed it. */
  dialog(options: DialogOptions): Promise<string | null>;
  /** Loads the bookings again. */
  reload(): Promise<void>;
  /**
   * What the dialog of "Subscribe" starts with, from a page that runs the action itself; no view sets it. `mine`: only
   * the person's own bookings (the default), or, `false`, everyone's.
   */
  readonly feed?: { readonly mine?: boolean };
}

/**
 * What a contribution about a booking gets: the booking as the component last saw it (a copy: changing it changes
 * nothing), its type, and what the user may do with it.
 */
export interface BookingContext extends ViewContext {
  readonly booking: Booking;
  readonly type: BookingType | undefined;
  /** What the user may do with the booking (M3 spec §3.8): `update`, `delete`, `cancel`, `approve`. */
  readonly allowed: readonly BookingAction[];
  /**
   * A person's name as the view's read gave it (M5 spec §12.5: the bookings' `created_by` and `booked_for`); '' for
   * nobody, and for one the read didn't name.
   */
  personName(id: string | null): string;
}

/** What a contribution about a resource's row gets: the resource as the view's read gave it. */
export interface ResourceContext extends ViewContext {
  readonly resource: Resource;
}

export interface UiPlugin {
  readonly name: string;
  /** Adds the plugin's contributions; `context` when `loadPluginUi` loaded it, not through `registry.use`. */
  register(registry: Registry, context?: UiContext): void;
}

export interface Registry {
  /** Lets `plugin` add its contributions. */
  use(plugin: UiPlugin): void;
  /** Adds (or, with an id already there, replaces) a contribution; answers a function that removes it. */
  add<P extends Point>(point: P, contribution: Points[P]): () => void;
  /** The point's contributions in order, without those that require a server plugin `active` lacks. */
  list<P extends Point>(point: P, active?: ReadonlySet<string>): Points[P][];
  /** Calls `callback` after every change; answers a function that stops it. */
  subscribe(callback: () => void): () => void;
  /** `run()`'s answer, or undefined when it throws: then the contribution is logged, once (spec §10.2). */
  attempt<T>(contribution: Contribution, run: () => T): T | undefined;
}

export function createRegistry(): Registry {
  const points = new Map<string, Map<string, Contribution>>();
  const subscribers = new Set<() => void>();
  const failed = new WeakSet<Contribution>();

  function changed(): void {
    for (const callback of [...subscribers]) {
      try {
        callback();
      } catch (error) {
        console.error(error);
      }
    }
  }

  const registry: Registry = {
    use(plugin) {
      plugin.register(registry);
    },
    add(point, contribution) {
      let entries = points.get(point);
      if (!entries) {
        entries = new Map();
        points.set(point, entries);
      }
      const added: Map<string, Contribution> = entries;
      added.set(contribution.id, contribution); // a Map keeps a replaced key in its place
      changed();
      return () => {
        if (added.get(contribution.id) !== contribution) return;
        added.delete(contribution.id);
        changed();
      };
    },
    list<P extends Point>(point: P, active?: ReadonlySet<string>): Points[P][] {
      const entries = [...(points.get(point)?.values() ?? [])] as Points[P][];
      return entries.filter((c) => c.requires === undefined || active?.has(c.requires) === true);
    },
    subscribe(callback) {
      subscribers.add(callback);
      return () => {
        subscribers.delete(callback);
      };
    },
    attempt(contribution, run) {
      try {
        return run();
      } catch (error) {
        if (!failed.has(contribution)) {
          failed.add(contribution);
          console.error(`UI plugin ${contribution.plugin}: ${contribution.id} failed`, error);
        }
        return undefined;
      }
    },
  };
  return registry;
}

/**
 * The editor for a field type: the last one added for it, leaving out those whose server plugin `active` lacks
 * (M5 spec §5.1). Undefined when there is none: the form then uses its own.
 */
export function editorFor(
  registry: Registry,
  type: string,
  active?: ReadonlySet<string>,
): FieldEditorContribution | undefined {
  return registry.list('fieldEditors', active).findLast((contribution) => contribution.type === type);
}

/** The registry `<os-timeline>` reads unless it's given another. */
export const defaultRegistry: Registry = createRegistry();
