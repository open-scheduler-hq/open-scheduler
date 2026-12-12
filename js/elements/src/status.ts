/**
 * The status actions of a booking's menu (M2 spec §5.2): which ones a status offers to the user, the menu items, and
 * the texts of the dialog that asks for a comment. What the user may do comes with the timeline (M3 spec §3.8); the
 * server still has the last word, and a refusal comes back as a toast.
 */
import {
  type BookingAction,
  type HandoverAction,
  type StatusAction,
  type WaitingFor,
  waitingText,
} from '@open-scheduler/core';

export const STATUS_ACTIONS: readonly StatusAction[] = ['approve', 'decline', 'cancel'];

const BOOKING_ACTIONS: readonly BookingAction[] = [
  'update',
  'delete',
  'cancel',
  'approve',
  'view_private',
  'check_out',
  'return',
];

/** The handovers a menu offers (M8 spec §5.1), when the read's `actions` allow them. */
export const HANDOVER_ACTIONS: readonly HandoverAction[] = ['check_out', 'return'];

export function isHandover(action: StatusAction | HandoverAction): action is HandoverAction {
  return (HANDOVER_ACTIONS as readonly string[]).includes(action);
}

export type Offered = Record<StatusAction, boolean>;

/**
 * A requested booking can be approved, declined or cancelled; a confirmed one only cancelled; any other, nothing. Of
 * those, the menu offers what the user may do: approving and declining both need `approve`.
 */
export function statusItems(status: unknown, allowed: readonly BookingAction[]): Offered {
  const decides = status === 'requested' && allowed.includes('approve');
  return {
    approve: decides,
    decline: decides,
    cancel: (status === 'requested' || status === 'confirmed') && allowed.includes('cancel'),
  };
}

/**
 * A status as the list and the approvals inbox say it (M8 spec §3.5): its word, then, for a request waiting at one of
 * its type's stages, which.
 */
export function statusText(
  status: string,
  waiting: WaitingFor | null,
  t: (code: string, params?: Record<string, unknown>) => string,
): string {
  if (status === '') return '';
  const word = t(`ui.status.${status}`);
  return waiting ? `${word} · ${waitingText(waiting, t)}` : word;
}

/** The `allowed` actions an event carries; anything else counts as nothing allowed. */
export function allowedOf(value: unknown): BookingAction[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is BookingAction => BOOKING_ACTIONS.includes(item as BookingAction));
}

/** The menu items that need a right: our Edit `update`, Bryntum's own Delete `delete`. */
export const ITEM_RIGHTS: Readonly<Record<string, BookingAction>> = { editBooking: 'update', deleteEvent: 'delete' };

export interface MenuItem {
  /** The item's key in Bryntum's event menu. */
  id: string;
  /** The message code of its text. */
  text: string;
  /** An icon of Bryntum's own icon font. */
  icon: string;
  /** Its place: Bryntum's Edit is at 100, its Delete at 500. */
  weight: number;
}

/** Edit opens `<os-booking-form>` (M5 spec §6), where Bryntum's editor sat. */
export const EDIT_ITEM: MenuItem = { id: 'editBooking', text: 'ui.edit', icon: 'b-icon b-icon-edit', weight: 100 };

export const MENU_ITEMS: Readonly<Record<StatusAction, MenuItem>> = {
  approve: { id: 'approveBooking', text: 'ui.approve', icon: 'b-icon b-icon-check', weight: 200 },
  decline: { id: 'declineBooking', text: 'ui.decline', icon: 'b-icon b-icon-close', weight: 210 },
  cancel: { id: 'cancelBooking', text: 'ui.cancel_booking', icon: 'b-icon b-icon-remove-circle', weight: 220 },
};

/** Check out and Return, after the status items: the server lists them only where they apply (part D decision 28). */
export const HANDOVER_ITEMS: Readonly<Record<HandoverAction, MenuItem>> = {
  check_out: { id: 'checkOutBooking', text: 'ui.check_out', icon: 'b-icon b-icon-circle-arrow-up', weight: 230 },
  return: { id: 'returnBooking', text: 'ui.return', icon: 'b-icon b-icon-undo', weight: 240 },
};

export interface DialogTexts {
  title: string;
  /** The label of the comment box. */
  comment: string;
  /** The button that sends the action. */
  confirm: string;
  /** The button that backs out. */
  back: string;
  /** What else the action does, said above the comment box, e.g. that the form's unsaved changes go. */
  note?: string;
}

const TITLES: Readonly<Record<StatusAction | HandoverAction, string>> = {
  approve: 'ui.approve_title',
  decline: 'ui.decline_title',
  cancel: 'ui.cancel_title',
  check_out: 'ui.check_out_title',
  return: 'ui.return_title',
};

/** The dialog's texts for `action`, in the language of `t`: a status change, or a handover the form asks about. */
export function dialogTexts(action: StatusAction | HandoverAction, t: (code: string) => string): DialogTexts {
  return {
    title: t(TITLES[action]),
    comment: t('ui.comment'),
    confirm: t((isHandover(action) ? HANDOVER_ITEMS[action] : MENU_ITEMS[action]).text),
    back: t('ui.back'),
  };
}
