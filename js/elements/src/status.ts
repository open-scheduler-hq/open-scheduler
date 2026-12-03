/**
 * The status actions of a booking's menu (M2 spec §5.2): which ones a status offers, the menu items, and the texts of
 * the dialog that asks for a comment. Whether the user may approve is the server's call: a refusal comes back as a
 * toast.
 */
import type { StatusAction } from '@open-scheduler/core';

export const STATUS_ACTIONS: readonly StatusAction[] = ['approve', 'decline', 'cancel'];

export type Offered = Record<StatusAction, boolean>;

/** A requested booking can be approved, declined or cancelled; a confirmed one only cancelled; any other, nothing. */
export function statusItems(status: unknown): Offered {
  return {
    approve: status === 'requested',
    decline: status === 'requested',
    cancel: status === 'requested' || status === 'confirmed',
  };
}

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

export const MENU_ITEMS: Readonly<Record<StatusAction, MenuItem>> = {
  approve: { id: 'approveBooking', text: 'ui.approve', icon: 'b-icon b-icon-check', weight: 200 },
  decline: { id: 'declineBooking', text: 'ui.decline', icon: 'b-icon b-icon-close', weight: 210 },
  cancel: { id: 'cancelBooking', text: 'ui.cancel_booking', icon: 'b-icon b-icon-remove-circle', weight: 220 },
};

export interface DialogTexts {
  title: string;
  /** The label of the comment box. */
  comment: string;
  /** The button that sends the action. */
  confirm: string;
  /** The button that backs out. */
  back: string;
}

const TITLES: Readonly<Record<StatusAction, string>> = {
  approve: 'ui.approve_title',
  decline: 'ui.decline_title',
  cancel: 'ui.cancel_title',
};

/** The dialog's texts for `action`, in the language of `t`. */
export function dialogTexts(action: StatusAction, t: (code: string) => string): DialogTexts {
  return {
    title: t(TITLES[action]),
    comment: t('ui.comment'),
    confirm: t(MENU_ITEMS[action].text),
    back: t('ui.back'),
  };
}
