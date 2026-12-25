// @vitest-environment happy-dom
/**
 * A view opens `<os-booking-form>` in its dialog (M5 spec §6): with the view's read as `context`, the booking or the
 * drawn bar's draft; the form's events stop at the dialog, and the view dispatches its own.
 */
import { defaultRegistry } from '@open-scheduler/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drawnDraft, openBookingForm } from '../src/form/open';
import { fakeController, formRead, SCOPE, seriesWrite, storedBooking } from './form-fixtures';

describe('openBookingForm', () => {
  let root: ShadowRoot;
  const heard: string[] = [];
  const listen = (event: Event) => heard.push(event.type);

  beforeEach(() => {
    const host = document.createElement('div');
    document.body.append(host);
    root = host.attachShadow({ mode: 'open' });
    heard.length = 0;
    for (const type of TYPES) {
      document.addEventListener(type, listen);
    }
  });

  afterEach(() => {
    for (const type of TYPES) {
      document.removeEventListener(type, listen);
    }
    document.body.replaceChildren();
  });

  const TYPES = [
    'os-booking-saved',
    'os-booking-deleted',
    'os-series-saved',
    'os-series-deleted',
    'os-close',
    'os-error',
  ];

  function open(request: Parameters<typeof openBookingForm>[0]['request']) {
    const { controller } = fakeController(() => new Response(null, { status: 404 }));
    const context = { controller, timeline: formRead() };
    const handlers = {
      saved: vi.fn(),
      deleted: vi.fn(),
      seriesSaved: vi.fn(),
      seriesDeleted: vi.fn(),
      failed: vi.fn(),
      drafted: vi.fn(),
    };
    const opened = openBookingForm({
      host: root,
      locale: 'de',
      theme: 'dark',
      registry: defaultRegistry,
      context,
      request,
      ...handlers,
    });
    return { opened, context, handlers };
  }

  function fire(target: Element, type: string, detail: unknown): void {
    target.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  }

  it('opens the booking in a sheet, with the view’s read and registry', () => {
    const { opened, context } = open({ bookingId: 'b1' });
    const form = root.querySelector('dialog.os-sheet os-booking-form') as HTMLElement & Record<string, unknown>;
    expect(form).toBe(opened.form);
    expect([form.getAttribute('booking'), form.getAttribute('locale'), form.getAttribute('theme')]).toEqual([
      'b1',
      'de',
      'dark',
    ]);
    expect(form.context).toBe(context);
    expect(form.registry).toBe(defaultRegistry);
    // The sheet is named as the form's title, in the view's language.
    expect(root.querySelector('dialog.os-sheet')?.getAttribute('aria-label')).toBe('Buchung bearbeiten');
  });

  it('keeps the sheet named as the form titles itself: a series after "Edit the series"', () => {
    const { opened } = open({ bookingId: 'b1' });
    (opened.form as unknown as { titled(title: string): void }).titled('Serie bearbeiten');
    expect(root.querySelector('dialog.os-sheet')?.getAttribute('aria-label')).toBe('Serie bearbeiten');
  });

  it('opens a new booking from a draft', () => {
    const draft = {
      booking_type_id: 't',
      resources: [SCOPE],
      start: '2027-01-18T08:00:00Z',
      end: '2027-01-18T09:00:00Z',
    };
    const { opened } = open({ draft });
    expect(opened.form.hasAttribute('booking')).toBe(false);
    expect((opened.form as unknown as { draft: unknown }).draft).toEqual(draft);
    expect(root.querySelector('dialog.os-sheet')?.getAttribute('aria-label')).toBe('Neue Buchung');
  });

  it('stops the form’s saved event, hands it to the view, and closes', async () => {
    const { opened, handlers } = open({ bookingId: 'b1' });
    const detail = { booking: storedBooking(), warnings: [], created: false };
    fire(opened.form, 'os-booking-saved', detail);
    await opened.closed;
    expect(handlers.saved).toHaveBeenCalledWith(detail);
    expect(heard).toEqual([]);
  });

  it('stops a series’ saved and deleted events the same way (spec §7.3)', async () => {
    const saved = open({ bookingId: 'b1' });
    const detail = { series: seriesWrite([]), created: true };
    fire(saved.opened.form, 'os-series-saved', detail);
    await saved.opened.closed;
    expect(saved.handlers.seriesSaved).toHaveBeenCalledWith(detail);
    const deleted = open({ bookingId: 'b1' });
    fire(deleted.opened.form, 'os-series-deleted', { id: 's-1' });
    await deleted.opened.closed;
    expect(deleted.handlers.seriesDeleted).toHaveBeenCalledWith({ id: 's-1' });
    expect(heard).toEqual([]);
  });

  it('stops a delete the same way', async () => {
    const { opened, handlers } = open({ bookingId: 'b1' });
    fire(opened.form, 'os-booking-deleted', { id: 'b1' });
    await opened.closed;
    expect(handlers.deleted).toHaveBeenCalledWith({ id: 'b1' });
    expect(heard).toEqual([]);
  });

  it('closes on the form’s os-close, without telling the page', async () => {
    const { opened, handlers } = open({ bookingId: 'b1' });
    fire(opened.form, 'os-close', {});
    await opened.closed;
    expect(heard).toEqual([]);
    expect(handlers.saved).not.toHaveBeenCalled();
  });

  it('hands the form’s type and resources to the view as they change, and lets the page hear them too', () => {
    const { opened, handlers } = open({ draft: { resources: [SCOPE] } });
    const detail = { bookingType: 't', resources: [SCOPE] };
    fire(opened.form, 'os-draft-change', detail);
    expect(handlers.drafted).toHaveBeenCalledWith(detail);
    expect(root.querySelector('dialog')?.open).toBe(true);
  });

  it('passes a load failure on, and stays open so the form can say what happened', () => {
    const { opened, handlers } = open({ bookingId: 'b1' });
    const detail = { problem: { status: 404 }, message: 'Not found' };
    fire(opened.form, 'os-error', detail);
    expect(handlers.failed).toHaveBeenCalledWith(detail);
    expect(root.querySelector('dialog')?.open).toBe(true);
    expect(heard).toEqual([]);
  });
});

describe('drawnDraft', () => {
  it('starts a drawn bar’s booking with the first type, the row and the instants the bar shows', () => {
    const toUtc = (shown: Date) => new Date(shown.getTime() - 3_600_000); // a display zone an hour ahead
    expect(
      drawnDraft({
        typeId: 'lab',
        resourceId: SCOPE,
        start: new Date('2027-01-18T10:00:00Z'),
        end: new Date('2027-01-18T11:00:00Z'),
        toUtc,
      }),
    ).toEqual({
      booking_type_id: 'lab',
      resources: [SCOPE],
      start: new Date('2027-01-18T09:00:00Z'),
      end: new Date('2027-01-18T10:00:00Z'),
    });
  });

  it('leaves the resources to the form when the view names none (a calendar showing several)', () => {
    const draft = drawnDraft({ typeId: 'lab', start: new Date(0), end: new Date(0), toUtc: (d) => d });
    expect(draft.resources).toEqual([]);
  });

  it('leaves the type to the form when the workspace has none', () => {
    const draft = drawnDraft({ resourceId: SCOPE, start: new Date(0), end: new Date(0), toUtc: (d) => d });
    expect(draft).not.toHaveProperty('booking_type_id');
  });
});
