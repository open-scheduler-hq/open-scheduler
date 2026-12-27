/**
 * How a view opens `<os-booking-form>` (M5 spec §6): in a sheet over the view, with the view's read as `context`, for a
 * booking or for the bar the user drew. Before what was entered goes, the user is asked. The form's events stop at the
 * sheet: the view handles them and dispatches its own, so a page hears each change once (spec §2.1).
 */
import { createTranslator, type Registry } from '@open-scheduler/core';
import { openDialog, openSheet } from '../dialog';
import type { OsBookingFormEventMap } from '../events';
import type { Theme } from '../theme';
import type { FormDraft } from './options';
import type { FormContext } from './os-booking-form';

/** What the form opens: a booking, or a new one from a draft. */
export type FormRequest = { readonly bookingId: string } | { readonly draft: FormDraft };

export interface OpenFormOptions {
  /** Where the sheet goes: the view's shadow root. */
  readonly host: ShadowRoot;
  /** The view's locale tag. */
  readonly locale: string;
  /** The view's theme. */
  readonly theme: Theme;
  /** A narrow view: the sheet covers its box instead of centring (M5 spec §16.1). */
  readonly cover?: Element;
  readonly registry: Registry;
  readonly context: FormContext;
  readonly request: FormRequest;
  /** The form saved the booking, an edit or a status change; the sheet then closes. */
  readonly saved: (detail: OsBookingFormEventMap['os-booking-saved']) => void;
  /** The form deleted the booking; the sheet then closes. */
  readonly deleted: (detail: OsBookingFormEventMap['os-booking-deleted']) => void;
  /** The form saved a series, its changes or a status change; the sheet then closes. */
  readonly seriesSaved: (detail: OsBookingFormEventMap['os-series-saved']) => void;
  /** The form deleted a series; the sheet then closes. */
  readonly seriesDeleted: (detail: OsBookingFormEventMap['os-series-deleted']) => void;
  /** The form couldn't load; it says so itself, and stays until the user closes it. */
  readonly failed: (detail: OsBookingFormEventMap['os-error']) => void;
  /** The form's type or resources, at first and as the user changes them; the page hears of it too. */
  readonly drafted?: (detail: OsBookingFormEventMap['os-draft-change']) => void;
}

export interface OpenForm {
  readonly form: HTMLElement;
  readonly closed: Promise<void>;
  close(): void;
}

/** The form's properties a view sets before it connects, so it builds once, from them. */
interface FormProperties {
  readonly edited: boolean;
  readonly saving: boolean;
  registry: Registry;
  context: FormContext;
  draft: FormDraft | null;
  titled: (title: string) => void;
}

export function openBookingForm(options: OpenFormOptions): OpenForm {
  const { host, request } = options;
  const document = host.ownerDocument;
  const form = document.createElement('os-booking-form') as HTMLElement & Partial<FormProperties>;
  form.setAttribute('locale', options.locale);
  form.setAttribute('theme', options.theme);
  if ('bookingId' in request) form.setAttribute('booking', request.bookingId);
  form.registry = options.registry;
  form.context = options.context;
  if ('draft' in request) form.draft = request.draft;
  // Named as the form titles itself, in the view's language; the form says when that changes ("Edit the series").
  const { t } = createTranslator(options.locale);
  const title = t('bookingId' in request ? 'ui.form.edit_title' : 'ui.form.new_title');
  const gone = new AbortController();
  let asking = false;
  /** The user's way out: what was entered goes only once they say so, and never while it's being saved. */
  const leave = async (): Promise<void> => {
    if (form.saving || asking) return;
    if (form.edited) {
      asking = true;
      const actions = [
        { id: 'keep', text: t('ui.form.keep') },
        { id: 'discard', text: t('ui.form.discard'), primary: true },
      ];
      const answer = await openDialog(host, { title: t('ui.form.discard_title'), actions }, gone.signal);
      asking = false;
      if (answer !== 'discard') return;
    }
    sheet.close();
  };
  const sheet = openSheet(host, form, options.cover, title, () => void leave());
  void sheet.closed.then(() => gone.abort());
  form.titled = sheet.rename;
  const on = <K extends keyof OsBookingFormEventMap>(type: K, then: (detail: OsBookingFormEventMap[K]) => void) => {
    form.addEventListener(type, (event) => {
      event.stopPropagation();
      then((event as CustomEvent<OsBookingFormEventMap[K]>).detail);
    });
  };
  on('os-booking-saved', (detail) => {
    options.saved(detail);
    sheet.close();
  });
  on('os-booking-deleted', (detail) => {
    options.deleted(detail);
    sheet.close();
  });
  on('os-series-saved', (detail) => {
    options.seriesSaved(detail);
    sheet.close();
  });
  on('os-series-deleted', (detail) => {
    options.seriesDeleted(detail);
    sheet.close();
  });
  on('os-close', () => void leave());
  on('os-error', (detail) => options.failed(detail));
  form.addEventListener('os-draft-change', (event) => {
    options.drafted?.((event as CustomEvent<OsBookingFormEventMap['os-draft-change']>).detail);
  });
  return { form, closed: sheet.closed, close: sheet.close };
}

/**
 * A drawn bar's booking (spec §6): the bar's row, and the instants of the times the bar shows (`toUtc`: from the
 * view's display zone). The form picks the type, the first the user can book the row with, unless `typeId` names one,
 * and puts the times on the type's grid.
 */
export function drawnDraft(bar: {
  readonly typeId?: string | undefined;
  /** The resource drawn on; none in a calendar that shows several. */
  readonly resourceId?: string | undefined;
  readonly start: Date;
  readonly end: Date;
  readonly toUtc: (shown: Date) => Date;
}): FormDraft {
  return {
    ...(bar.typeId === undefined ? {} : { booking_type_id: bar.typeId }),
    resources: bar.resourceId === undefined ? [] : [bar.resourceId],
    start: bar.toUtc(bar.start),
    end: bar.toUtc(bar.end),
  };
}
