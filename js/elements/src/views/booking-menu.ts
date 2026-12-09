/**
 * A booking's menu, shared by the views (M5 spec §2.2, §12.2): Edit, which opens the form (spec §6), then approve,
 * decline and cancel (M2 spec §5.2), Check out and Return where the read allows them (M8 spec §5.1), then the view's own Delete if it has one (the timeline and the calendar use
 * Bryntum's), then the plugins' items (M4 spec §10.2). The entries are neutral; each view puts them into its Bryntum
 * menu (`EventMenu`, `CellMenu`).
 */
import type { MenuItemEntry } from '@bryntum/core-community';
import { type HandoverAction, handoverOffered, type StatusAction } from '@open-scheduler/core';
import {
  allowedOf,
  EDIT_ITEM,
  HANDOVER_ACTIONS,
  HANDOVER_ITEMS,
  MENU_ITEMS,
  STATUS_ACTIONS,
  statusItems,
} from '../status';

/** What a menu needs to know about the booking it opens on. */
export interface MenuRecord {
  status: unknown;
  /** What the user may do with it, as the read says (anything but a list of actions is nothing). */
  allowed: unknown;
  /** A busy block, a private block or another workspace's booking: no menu. */
  inert: boolean;
  /** Still being drawn: not on the server yet. */
  creating: boolean;
  /** "Waiting for: Team lead (1 of 2)" for a request at one of its type's stages (M8 spec §3.5); else none. */
  waiting?: string;
  /** Its start, and the time to judge it by: Check out waits until a day before the start (final review I5). */
  start?: Date | string;
  now?: Date;
}

export interface MenuEntry {
  /** The item's key in Bryntum's menu. */
  id: string;
  text: string;
  icon?: string;
  weight: number;
  hidden: boolean;
  separator?: boolean;
  /** Shown but not chosen: the stage a request waits at. */
  disabled?: boolean;
  onItem: () => void;
}

/** A plugin's item, its text in the view's language. */
export interface PluginMenuItem {
  text: string;
  run: () => void;
}

export interface MenuHandlers {
  edit(): void;
  /** A status action, or a handover (M8 spec §5.1), which sends at once. */
  status(action: StatusAction | HandoverAction): void;
  /** The view's own Delete; left out where Bryntum's Delete is used. */
  remove?: () => void;
  plugins: readonly PluginMenuItem[];
}

/** The view's own Delete: where Bryntum's sits (weight 500). */
export const DELETE_ITEM = { id: 'deleteBooking', text: 'ui.delete', icon: 'b-icon b-icon-trash', weight: 500 };

/** The key of the item that names the stage a request waits at. */
export const WAITING_ITEM = 'waitingFor';

/** Plugins' items come after the core's. */
const PLUGIN_MENU_WEIGHT = 600;

/**
 * The menu's entries for a booking: what its status allows and the user may do (M3 spec §3.8), in `words`; null for a
 * record that gets no menu. Hidden entries stay in the list, so a view can hide an item it configured.
 */
export function bookingMenuEntries(
  record: MenuRecord,
  words: (code: string) => string,
  handlers: MenuHandlers,
): MenuEntry[] | null {
  if (record.inert) return null;
  const allowed = allowedOf(record.allowed);
  const offered = statusItems(record.status, allowed);
  const entries: MenuEntry[] = [
    { ...EDIT_ITEM, text: words(EDIT_ITEM.text), hidden: !allowed.includes('update'), onItem: () => handlers.edit() },
    ...STATUS_ACTIONS.map((action) => {
      const item = MENU_ITEMS[action];
      return {
        ...item,
        text: words(item.text),
        hidden: !offered[action] || record.creating,
        onItem: () => handlers.status(action),
      };
    }),
  ];
  for (const action of HANDOVER_ACTIONS) {
    if (!allowed.includes(action)) continue;
    if (record.start && !handoverOffered(action, record.start, record.now ?? new Date())) continue;
    const item = HANDOVER_ITEMS[action];
    entries.push({ ...item, text: words(item.text), hidden: record.creating, onItem: () => handlers.status(action) });
  }
  if (record.waiting) {
    // The stage a request waits at, first and disabled (M8 part B plan, decision 29); a string text Bryntum encodes.
    const waiting = { id: WAITING_ITEM, text: record.waiting, weight: 50, hidden: false, disabled: true };
    entries.unshift({ ...waiting, onItem: () => {} });
  }
  const remove = handlers.remove;
  if (remove) {
    const hidden = !allowed.includes('delete') || record.creating;
    entries.push({ ...DELETE_ITEM, text: words(DELETE_ITEM.text), hidden, onItem: () => remove() });
  }
  handlers.plugins.forEach((plugin, index) => {
    entries.push({
      id: `osPlugin${index}`,
      // A string `text` is encoded by Bryntum (docs/bryntum.md).
      text: plugin.text,
      weight: PLUGIN_MENU_WEIGHT + index,
      separator: index === 0,
      hidden: false,
      onItem: () => plugin.run(),
    });
  });
  return entries;
}

/** Puts the entries into a Bryntum menu's `items` (in its `processItems`): each takes its key's place. */
export function putMenuEntries(items: Record<string, MenuItemEntry>, entries: readonly MenuEntry[]): void {
  for (const { id, separator, ...item } of entries) {
    items[id] = (separator ? { ...item, separator } : item) as MenuItemEntry;
  }
}

/**
 * Makes a booking menu that Bryntum opens from a `contextmenu` of its own stay open, at its point, in the shadow root
 * `root` (review of the CI run after M5 part F; docs/bryntum.md).
 *
 * Bryntum dispatches such an event from script for a finger held 700 ms on a touch screen, and for Space or Shift+F10
 * on a focused booking. Its menu feature awaits the view's `processItems`, then aligns the menu to the event's
 * `offsetX` and `offsetY`. Browsers work those out when first read, against the event's target, and once a
 * script-dispatched event that isn't composed has left a shadow root, its target is cleared; the await resumes only
 * then. Read that late, the offsets fall back to the client's coordinates (Firefox: the page's), which lie outside the
 * booking: Bryntum hides the menu as out of view as soon as it opens, or shows it far from the booking. So the
 * offsets are worked out here, while the event is on its way, and pinned to the event. A browser's own `contextmenu`
 * (a right click, the menu key) is left alone: its await resumes during the dispatch.
 */
export function keepMenuPoint(root: ShadowRoot): void {
  root.addEventListener(
    'contextmenu',
    (event) => {
      if (event.isTrusted) return;
      const { offsetX, offsetY } = event as MouseEvent;
      Object.defineProperties(event, {
        offsetX: { value: offsetX, configurable: true },
        offsetY: { value: offsetY, configurable: true },
      });
    },
    { capture: true },
  );
}
