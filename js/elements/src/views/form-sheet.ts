/**
 * The booking form in a sheet over a view (M5 spec §6), shared by the views (spec §2.2): one at a time, with the view's
 * read as its context. While it's open, the booking's live changes and the view's loads wait (a load would replace the
 * stores, and with them a drawn bar). However it closes, a drawn booking the form didn't save goes, and the waits end.
 */
import {
  type Booking,
  isShown,
  type Registry,
  type TimelineController,
  type ViewSession,
  type Warning,
} from '@open-scheduler/core';
import { emit, type OsTimelineEventMap } from '../events';
import { type FormRequest, type OpenForm, openBookingForm } from '../form/open';
import type { FormDraft } from '../form/options';
import { OsBookingForm } from '../form/os-booking-form';
import { NARROW_PX } from '../narrow';
import type { Theme } from '../theme';

/** A booking the user drew, which the form is for: it shows until the form saves it or closes. */
export interface Drawn {
  readonly id: string;
  /** Takes the drawn booking off the view. */
  discard(): void;
  /** The form's type, at first and as the user picks another: the drawn booking shows as one of it. */
  typed?(typeId: string): void;
}

/** What the sheet needs of its view. */
export interface SheetHost {
  /** Sends the events. */
  readonly element: HTMLElement;
  /** Where the sheet goes. */
  readonly root: ShadowRoot;
  readonly controller: TimelineController | undefined;
  /** The view's locale tag. */
  readonly locale: string;
  /** The view's theme, which its forms show too. */
  readonly theme: Theme;
  readonly registry: Registry;
  readonly session: ViewSession;
  /** The server's version of a booking that still shows takes the view's. */
  put(booking: Booking): Promise<void>;
  /** A booking leaves the view. */
  remove(id: string): void;
  warned(warnings: readonly Warning[], type?: string): void;
  /** Reads the view's window again (after a series write). */
  reload(): Promise<void>;
}

export class FormSheet {
  readonly #host: SheetHost;
  #sheet: OpenForm | undefined;

  constructor(host: SheetHost) {
    this.#host = host;
  }

  /** Whether a form is open. */
  get isOpen(): boolean {
    return this.#sheet !== undefined;
  }

  /**
   * Opens the form for `request`; with one open already (or no controller), only a drawn booking
   * goes. The page is asked first and may take the booking: a new one (`os-new-booking`), or one that exists
   * (`os-open-booking`).
   */
  open(request: FormRequest, drawn?: Drawn): void {
    const free = this.#host.controller !== undefined && !this.#sheet;
    const asks = () => ('draft' in request ? this.#asksNew(request.draft) : this.#asksOpen(request.bookingId));
    if (free && asks()) this.#open(request, drawn);
    else drawn?.discard();
  }

  /**
   * Opens the view's own form for a booking, without asking the page: the page wants it. A page asks at the first click
   * of a double click (`os-booking-click`), so the second one lands in the form: that one presses nothing.
   */
  openOwn(bookingId: string): void {
    if (this.#sheet) return;
    this.#open({ bookingId });
    const { root } = this.#host;
    const begun = new AbortController();
    const press = (event: Event) => {
      // `detail` counts the clicks that follow each other: the first one in the form counts 1, from a keyboard 0.
      if (!this.#sheet || (event as MouseEvent).detail < 2) return begun.abort();
      event.preventDefault();
      event.stopPropagation();
    };
    for (const name of ['mousedown', 'click'])
      root.addEventListener(name, press, { capture: true, signal: begun.signal });
  }

  #open(request: FormRequest, drawn?: Drawn): void {
    const host = this.#host;
    const controller = host.controller;
    if (!controller) return;
    const registry = host.element.ownerDocument.defaultView?.customElements ?? customElements;
    if (!registry.get('os-booking-form')) registry.define('os-booking-form', OsBookingForm);
    const release = 'bookingId' in request ? host.session.hold(request.bookingId) : () => undefined;
    const busy = host.session.busyUntil();
    let saved = false;
    const sheet = openBookingForm({
      host: host.root,
      locale: host.locale,
      theme: host.theme,
      ...narrowCover(host.element),
      registry: host.registry,
      context: { controller, timeline: controller.timeline },
      request,
      saved: (detail) => {
        saved = true;
        void this.#saved(detail, drawn).catch((error: unknown) => console.error(error));
      },
      deleted: (detail) => {
        host.remove(detail.id);
        emit(host.element, 'os-booking-deleted', detail);
      },
      // A series write adds and removes occurrences its answer doesn't list: the view reads its window again. A booking
      // drawn for a new series goes when the sheet closes; the reload brings the occurrences.
      seriesSaved: (detail) => {
        void host.reload().catch((error: unknown) => console.error(error));
        emit(host.element, 'os-series-saved', detail);
      },
      seriesDeleted: (detail) => {
        void host.reload().catch((error: unknown) => console.error(error));
        emit(host.element, 'os-series-deleted', detail);
      },
      failed: (detail) => emit(host.element, 'os-error', detail),
      drafted: ({ bookingType }) => {
        if (bookingType !== null) drawn?.typed?.(bookingType);
      },
    });
    this.#sheet = sheet;
    void sheet.closed.then(() => {
      if (this.#sheet === sheet) this.#sheet = undefined;
      if (drawn && !saved) drawn.discard();
      release();
      busy();
    });
  }

  /** Whether the page leaves a new booking to the view's form (`os-new-booking` not prevented). */
  #asksNew(draft: FormDraft): boolean {
    if (!(draft.start instanceof Date) || !(draft.end instanceof Date)) return true;
    const resources = (draft.resources ?? []).map((item) => (typeof item === 'string' ? item : item.resource_id));
    const detail = { resources, start: draft.start, end: draft.end };
    return !emit(this.#host.element, 'os-new-booking', detail, { cancelable: true }).defaultPrevented;
  }

  /** Whether the page leaves a booking that exists to the view's form (`os-open-booking` not prevented). */
  #asksOpen(id: string): boolean {
    const { controller, element } = this.#host;
    const booking = controller?.known(id);
    if (!booking) return true;
    const detail = { booking, allowed: controller?.timeline?.allowed[id] ?? [] };
    return !emit(element, 'os-open-booking', detail, { cancelable: true }).defaultPrevented;
  }

  close(): void {
    this.#sheet?.close();
  }

  /**
   * The form saved a booking, an edit or a status change: the server's version takes the view's (a drawn booking's
   * too), or the booking goes when it no longer shows (declined, cancelled); then the page hears of it.
   */
  async #saved(detail: OsTimelineEventMap['os-booking-saved'], drawn?: Drawn): Promise<void> {
    const { warnings: _warnings, usage: _usage, ...booking } = detail.booking;
    if (drawn && drawn.id !== booking.id) drawn.discard();
    if (isShown(booking.status)) await this.#host.put(booking);
    else this.#host.remove(booking.id);
    this.#host.warned(detail.warnings, booking.booking_type_id);
    emit(this.#host.element, 'os-booking-saved', detail);
  }
}

/** A view under 600 px wide gets its sheet over its own box (M5 spec §16.1). */
function narrowCover(element: HTMLElement): { cover?: Element } {
  const width = element.getBoundingClientRect().width;
  return width > 0 && width < NARROW_PX ? { cover: element } : {};
}
