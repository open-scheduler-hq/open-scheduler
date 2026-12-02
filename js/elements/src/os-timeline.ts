/**
 * `<os-timeline>`: one workspace's bookings on Bryntum Scheduler Community, in a shadow DOM (spec §6.3).
 *
 * Every change is sent to the server before it becomes final: a drag, resize or editor save waits for the answer, keeps
 * the change on 2xx and snaps back otherwise, with the translated message in a toast. After a 412 (or a booking that's
 * gone) the timeline loads again.
 *
 * Bryntum's texts follow one locale per page (its `LocaleManager` is global), so two timelines with different `locale`
 * attributes share the last one's Bryntum texts; our own messages follow each element's attribute.
 */
import { LocaleManager, type Model, Store, StringHelper } from '@bryntum/core-community';
// Grid registers its tree column and tree feature when these modules load, and Scheduler's entry doesn't import them.
import '@bryntum/grid-community/lib/Grid/column/TreeColumn.js';
import '@bryntum/grid-community/lib/Grid/feature/Tree.js';
import type { ColumnStore } from '@bryntum/grid-community';
import type { AssignmentModel, EventModel, ProjectModelCommunity, ResourceModel } from '@bryntum/scheduler-community';
import { Scheduler } from '@bryntum/scheduler-community';
// Bryntum's German texts; English is built in.
import '@bryntum/scheduler-community/lib/Scheduler/localization/De.js';
import {
  type Booking,
  createApiClient,
  createTranslator,
  type EditResult,
  type Failure,
  type Locale,
  localProblem,
  type Problem,
  ProblemError,
  type ResourceRow,
  type SchedulerData,
  TimelineController,
  type Translator,
  type Warning,
} from '@open-scheduler/core';
import { ensureIconFont, styleSheet } from './assets';
import { createInput, type EditorValues, followTypeDefault, updatePatch } from './edits';
import { emit, type OsTimelineEventMap } from './events';
import { ATTRIBUTES, readOptions, type TimelineOptions, type View } from './options';
import { covers, loadWindow, type Range, visibleRange } from './range';
import { Toasts } from './toast';

export type HeaderSource = () => Record<string, string> | Promise<Record<string, string>>;

const PRESETS: Record<View, { base: string; tickWidth?: number }> = {
  week: { base: 'dayAndWeek' },
  month: { base: 'dayAndMonth', tickWidth: 40 },
};
const BRYNTUM_LOCALES: Record<Locale, string> = { en: 'En', de: 'De' };
/** Bryntum's `En` starts weeks on Sunday and `De` on Monday; the week view follows. */
const WEEK_STARTS: Record<Locale, number> = { en: 0, de: 1 };
const RANGE_DEBOUNCE_MS = 200;

/** What Bryntum's async finalize hooks hand us (the typings call some of these `object`). */
interface FinalizeContext {
  async: boolean;
  finalize: (ok: boolean) => void;
  eventRecord: EventModel;
  startDate: Date;
  endDate: Date;
}

interface DropContext extends FinalizeContext {
  resourceRecord?: ResourceModel;
  newResource?: ResourceModel;
}

interface SaveContext {
  async?: boolean;
  finalize: (ok: boolean) => void;
}

interface DeleteContext {
  finalize: (ok: boolean) => void;
}

interface TypeChange {
  value: unknown;
  oldValue: unknown;
  userAction?: boolean;
}

interface EditorFields {
  typeField?: { label: string; on: (event: 'change', handler: (change: TypeChange) => void) => void };
  descriptionField?: { label: string };
  amountField?: { label: string; placeholder: string; hidden: boolean; value: number | null };
}

function isBusy(record: Model | undefined): boolean {
  return record?.get('busy') === true;
}

function isBookable(record: Model | undefined | null): boolean {
  return Boolean(record) && record?.get('bookable') !== false;
}

/**
 * A drag or drag-create validator's answer. Bryntum accepts `{ valid, message }` from both (the drag-create typings
 * say `boolean` only) and puts the message into its tooltip as HTML, so it's encoded.
 */
function bookableRow(record: Model | undefined | null, message: string): boolean {
  if (isBookable(record)) return true;
  return { valid: false, message: StringHelper.encodeHtml(message) } as unknown as boolean;
}

export class OsTimeline extends HTMLElement {
  static readonly observedAttributes: readonly string[] = ATTRIBUTES;

  readonly #root: ShadowRoot;
  readonly #container: HTMLDivElement;
  readonly #toasts: Toasts;
  /** The booking types of the workspace, for the editor's type field. */
  readonly #types = new Store({ data: [] });
  #translator: Translator = createTranslator('en');
  #options: TimelineOptions | undefined;
  #getHeaders: HeaderSource | undefined;
  #controller: TimelineController | undefined;
  #scheduler: Scheduler | undefined;
  /** The window the stores hold, and the latest range Bryntum showed. */
  #loaded: Range | undefined;
  #visible: Range | undefined;
  #loadToken = 0;
  #pendingEdits = 0;
  #deferredLoad: 'range' | 'reload' | undefined;
  #rangeTimer: ReturnType<typeof setTimeout> | undefined;
  #scheduled = false;
  #rebuildClient = true;
  #warnedMissing = false;
  /** The booking in the editor, and the editors whose type field we listen to. */
  #editing: EventModel | undefined;
  readonly #watchedEditors = new WeakSet<object>();

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: 'open' });
    this.#root.adoptedStyleSheets = [styleSheet()];
    this.#container = this.ownerDocument.createElement('div');
    this.#container.className = 'os-root';
    this.#root.append(this.#container);
    this.#toasts = new Toasts(this.#root);
  }

  /** Extra request headers, e.g. `() => ({ Authorization: 'Bearer …' })`. Never put tokens in attributes. */
  get getHeaders(): HeaderSource | undefined {
    return this.#getHeaders;
  }

  set getHeaders(value: HeaderSource | undefined) {
    this.#getHeaders = value;
    this.#rebuildClient = true;
    this.#schedule();
  }

  connectedCallback(): void {
    ensureIconFont(this.ownerDocument);
    this.#schedule();
  }

  disconnectedCallback(): void {
    this.#loadToken++;
    clearTimeout(this.#rangeTimer);
    this.#toasts.clear();
    this.#scheduler?.destroy();
    this.#scheduler = undefined;
    this.#loaded = undefined;
    this.#visible = undefined;
    this.#options = undefined;
  }

  attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (oldValue === newValue) return;
    if (name === 'api-base' || name === 'workspace' || name === 'credentials') this.#rebuildClient = true;
    this.#schedule();
  }

  /** Loads the timeline again, e.g. after the host changed bookings through the API. */
  async reload(): Promise<void> {
    await this.#requestLoad('reload');
  }

  /** Several attribute changes in one task apply together. */
  #schedule(): void {
    if (this.#scheduled) return;
    this.#scheduled = true;
    queueMicrotask(() => {
      this.#scheduled = false;
      if (this.isConnected) void this.#apply();
    });
  }

  async #apply(): Promise<void> {
    const read = readOptions((name) => this.getAttribute(name));
    if ('missing' in read) {
      if (!this.#warnedMissing) console.warn(`<os-timeline> needs the ${read.missing.join(' and ')} attribute.`);
      this.#warnedMissing = true;
      return;
    }
    const options = read.options;
    const before = this.#options;
    this.#options = options;
    if (before?.locale !== options.locale) this.#applyLocale(options.locale);
    if (this.#rebuildClient || !this.#controller) {
      this.#rebuildClient = false;
      const client = createApiClient({
        baseUrl: options.apiBase,
        credentials: options.credentials,
        ...(this.#getHeaders ? { getHeaders: this.#getHeaders } : {}),
      });
      this.#controller = new TimelineController({ client, workspaceId: options.workspaceId });
      this.#loaded = undefined;
    }
    const visible = visibleRange(options.view, options.date, WEEK_STARTS[options.locale]);
    const moved =
      before === undefined ||
      before.view !== options.view ||
      before.date.getTime() !== options.date.getTime() ||
      before.locale !== options.locale;
    if (!this.#scheduler) {
      this.#scheduler = this.#createScheduler(options.view, visible);
    } else if (moved) {
      this.#scheduler.viewPreset = { ...PRESETS[options.view], options: {} };
      void this.#scheduler.scrollToDate(visible.start, { block: 'start' });
    }
    if (moved || this.#loaded === undefined) this.#visible = visible;
    await this.#requestLoad(this.#loaded === undefined ? 'reload' : 'range');
  }

  #t(code: string, params?: Record<string, unknown>): string {
    return this.#translator.t(code, params);
  }

  #applyLocale(locale: Locale): void {
    this.#translator = createTranslator(locale);
    void LocaleManager.applyLocale(BRYNTUM_LOCALES[locale]);
    const scheduler = this.#scheduler;
    if (!scheduler) return;
    const column = (scheduler.columns as ColumnStore).first as unknown as { text: string } | undefined;
    if (column) column.text = this.#t('ui.name');
    scheduler.eventStore.forEach((record: Model) => {
      if (isBusy(record)) record.set('name', this.#t('ui.busy'));
    });
  }

  #createScheduler(view: View, visible: Range): Scheduler {
    const scheduler = new Scheduler({
      appendTo: this.#container,
      rootElement: this.#root,
      height: '100%',
      // Bryntum's CSS check would load Font Awesome and its CSS from CDNs; everything is bundled instead.
      detectCSSCompatibilityIssues: false,
      infiniteScroll: true,
      viewPreset: PRESETS[view],
      startDate: visible.start,
      endDate: visible.end,
      visibleDate: { date: visible.start, block: 'start' },
      resourceStore: { tree: true },
      columns: [{ type: 'tree', field: 'name', text: this.#t('ui.name'), width: 220, editable: false }],
      eventRenderer: ({ eventRecord }: { eventRecord: EventModel }) => StringHelper.encodeHtml(eventRecord.name ?? ''),
      features: {
        tree: true,
        cellEdit: false,
        cellMenu: false,
        eventTooltip: { template: ({ eventRecord }: { eventRecord: EventModel }) => this.#tooltip(eventRecord) },
        eventMenu: {
          items: { showDetails: false, unassignEvent: false, copyEvent: false, cutEvent: false },
          processItems: ({ eventRecord }: { eventRecord: EventModel }) => !isBusy(eventRecord),
        },
        scheduleMenu: { items: { addEvent: false } },
        eventDrag: {
          copyKey: '',
          validatorFn: ({ newResource }: { newResource?: ResourceModel }) =>
            bookableRow(newResource, this.#t('ui.group_not_bookable')),
        },
        eventDragCreate: {
          validatorFn: ({ resourceRecord }: { resourceRecord?: ResourceModel }) =>
            bookableRow(resourceRecord, this.#t('ui.group_not_bookable')),
        },
        eventEdit: {
          items: {
            nameField: null,
            resourceField: null,
            typeField: {
              type: 'combo',
              name: 'bookingTypeId',
              label: this.#t('ui.type'),
              weight: 50,
              store: this.#types,
              valueField: 'id',
              displayField: 'name',
              editable: false,
              required: true,
            },
            descriptionField: { type: 'textarea', name: 'description', label: this.#t('ui.description'), weight: 700 },
            amountField: { type: 'number', name: 'amount', label: this.#t('ui.amount'), weight: 750, min: 0 },
          },
        },
      },
    });
    // Attached here rather than in the config: the typings describe some of these payloads more loosely than Bryntum
    // sends them (docs/bryntum.md), and our handlers name only the fields they read.
    scheduler.on({
      beforeEventDropFinalize: this.#onDrop,
      afterEventDrop: this.#onDropRefused,
      beforeEventResizeFinalize: this.#onResize,
      beforeDragCreateFinalize: this.#onDragCreate,
      // A double click on an empty spot creates a booking there: not on a group row (docs/bryntum.md).
      beforeAutoCreate: ({ resourceRecord }: { resourceRecord?: ResourceModel }) => isBookable(resourceRecord),
      beforeEventEdit: ({ eventRecord }: { eventRecord: EventModel }) => !isBusy(eventRecord),
      beforeEventEditShow: this.#onEditorShow,
      beforeEventSave: this.#onSave,
      beforeEventDelete: this.#onDelete,
      visibleDateRangeChange: this.#onRange,
    });
    return scheduler;
  }

  #tooltip(record: EventModel): string {
    const encode = StringHelper.encodeHtml;
    if (isBusy(record)) return encode(this.#t('ui.busy_load', { load: record.get('load') }));
    const when = new Intl.DateTimeFormat(this.#translator.locale, { dateStyle: 'medium', timeStyle: 'short' });
    const lines = [`<strong>${encode(record.name ?? '')}</strong>`];
    if (record.startDate instanceof Date && record.endDate instanceof Date) {
      lines.push(encode(when.formatRange(record.startDate, record.endDate)));
    }
    const description = record.get('description');
    if (typeof description === 'string' && description !== '') lines.push(encode(description));
    return lines.join('<br>');
  }

  // --- Loading -------------------------------------------------------------------------------------------------

  #onRange = ({ new: range }: { new: { startDate: Date; endDate: Date } }): void => {
    this.#visible = { start: range.startDate, end: range.endDate };
    clearTimeout(this.#rangeTimer);
    this.#rangeTimer = setTimeout(() => void this.#requestLoad('range'), RANGE_DEBOUNCE_MS);
  };

  /** `range` loads only when the visible range left the loaded window; `reload` always. Waits for open edits. */
  async #requestLoad(kind: 'range' | 'reload'): Promise<void> {
    if (this.#pendingEdits > 0) {
      this.#deferredLoad = kind === 'reload' || this.#deferredLoad === 'reload' ? 'reload' : 'range';
      return;
    }
    const options = this.#options;
    const visible = this.#visible;
    if (!options || !visible) return;
    if (kind === 'range' && covers(this.#loaded, visible)) return;
    await this.#load(loadWindow(options.view, visible));
  }

  async #load(window: Range): Promise<void> {
    const controller = this.#controller;
    const scheduler = this.#scheduler;
    if (!controller || !scheduler) return;
    const token = ++this.#loadToken;
    try {
      const data = await controller.load(window.start, window.end);
      if (token !== this.#loadToken || this.#scheduler !== scheduler) return; // a newer load or a teardown won
      this.#types.data = controller.bookingTypes.map((type) => ({ id: type.id, name: type.name, color: type.color }));
      await (scheduler.project as ProjectModelCommunity).loadInlineData(this.#storeData(data, scheduler));
      this.#loaded = window;
    } catch (error) {
      if (token !== this.#loadToken) return;
      if (!(error instanceof ProblemError)) console.error(error);
      const problem = error instanceof ProblemError ? error.problem : localProblem('unknown', 0);
      this.#fail('os-error', problem);
    }
  }

  /** Rows for the stores, keeping the rows the user collapsed collapsed. */
  #storeData(data: SchedulerData, scheduler: Scheduler) {
    const collapsed = new Set<string>();
    scheduler.resourceStore.traverse((record: Model) => {
      if (!record.isLeaf && !record.isExpanded(scheduler.resourceStore)) collapsed.add(String(record.id));
    });
    const keep = (rows: ResourceRow[]): ResourceRow[] =>
      rows.map((row) => ({
        ...row,
        expanded: !collapsed.has(row.id),
        ...(row.children ? { children: keep(row.children) } : {}),
      }));
    const perEvent = new Map<string, number[]>();
    for (const assignment of data.assignments) {
      const amounts = perEvent.get(assignment.eventId) ?? [];
      amounts.push(assignment.amount ?? Number.NaN);
      perEvent.set(assignment.eventId, amounts);
    }
    const events = data.events.map((event) => {
      if (event.busy) return { ...event, name: this.#t('ui.busy') };
      const amounts = perEvent.get(event.id) ?? [];
      return { ...event, amount: amounts.length === 1 && Number.isFinite(amounts[0]) ? amounts[0] : null };
    });
    return { resources: keep(data.resources), events, assignments: data.assignments };
  }

  // --- Edits -------------------------------------------------------------------------------------------------

  #onDrop = ({ context }: { context: DropContext }): void => {
    context.async = true;
    const record = context.eventRecord;
    const drag = this.#scheduler?.features.eventDrag as { mode?: string } | undefined;
    if (isBusy(record) || drag?.mode === 'copy' || !isBookable(context.newResource)) {
      context.finalize(false); // copies aren't supported yet; busy blocks and groups never move
      return;
    }
    const from = context.resourceRecord?.id;
    const to = context.newResource?.id;
    const swap = from !== undefined && to !== undefined && from !== to;
    void this.#edit(
      (controller) =>
        controller.move(String(record.id), {
          start: context.startDate,
          end: context.endDate,
          ...(swap ? { fromResourceId: String(from), toResourceId: String(to) } : {}),
        }),
      (ok) => context.finalize(ok),
    );
  };

  /**
   * Bryntum refuses a drop on a resource the booking already has by itself (it never assigns one event twice to a
   * resource), before `beforeEventDropFinalize`. Say why, as the server would have.
   */
  #onDropRefused = ({
    valid,
    context,
    resourceRecord,
    eventRecords,
  }: {
    valid: boolean;
    context?: { newResource?: ResourceModel };
    resourceRecord?: ResourceModel;
    eventRecords?: EventModel[];
  }): void => {
    const target = context?.newResource;
    const [record] = eventRecords ?? [];
    if (valid || !target || !record || target.id === resourceRecord?.id) return;
    if (!record.resources.some((resource) => resource.id === target.id)) return;
    this.#reject({ ok: false, problem: localProblem('booking.duplicate_resource'), reload: false });
  };

  #onResize = ({ context }: { context: FinalizeContext }): void => {
    context.async = true;
    const id = String(context.eventRecord.id);
    void this.#edit(
      (controller) => controller.move(id, { start: context.startDate, end: context.endDate }),
      (ok) => context.finalize(ok),
    );
  };

  /** Drawing a booking only opens the editor; saving it creates the booking. */
  #onDragCreate = ({
    context,
    eventRecord,
    resourceRecord,
  }: {
    context: FinalizeContext;
    eventRecord: EventModel;
    resourceRecord?: ResourceModel;
  }): void => {
    if (!isBookable(resourceRecord)) {
      context.async = true;
      context.finalize(false);
      return;
    }
    const [type] = this.#controller?.bookingTypes ?? [];
    if (type) {
      // The editor shows the type's default amount, so what it shows is what gets booked.
      eventRecord.set({ bookingTypeId: type.id, name: type.name, eventColor: type.color, amount: type.default_amount });
    }
  };

  #onEditorShow = ({ editor, eventRecord }: { editor: { widgetMap: EditorFields }; eventRecord: EventModel }) => {
    this.#editing = eventRecord;
    const { typeField, descriptionField, amountField } = editor.widgetMap;
    if (typeField && amountField && !this.#watchedEditors.has(editor)) {
      this.#watchedEditors.add(editor);
      // On a new booking the amount follows the chosen type's default until the user picks an amount.
      typeField.on('change', ({ value, oldValue, userAction }) => {
        if (!userAction || !this.#editing?.isCreating) return;
        amountField.value = followTypeDefault(
          amountField.value,
          this.#defaultAmount(oldValue),
          this.#defaultAmount(value),
        );
      });
    }
    if (typeField) typeField.label = this.#t('ui.type');
    if (descriptionField) descriptionField.label = this.#t('ui.description');
    if (amountField) {
      amountField.label = this.#t('ui.amount');
      amountField.placeholder = this.#t('ui.full_capacity');
      amountField.hidden = !eventRecord.isCreating && eventRecord.assignments.length > 1;
    }
  };

  #defaultAmount(typeId: unknown): number | null {
    return this.#controller?.bookingTypes.find((type) => type.id === typeId)?.default_amount ?? null;
  }

  #onSave = ({
    eventRecord,
    resourceRecords,
    values,
    context,
  }: {
    eventRecord: EventModel;
    resourceRecords?: ResourceModel[];
    values: EditorValues;
    context: SaveContext;
  }): void => {
    context.async = true;
    const finalize = (ok: boolean) => context.finalize(ok);
    const startDate = values.startDate ?? (eventRecord.startDate as Date);
    const endDate = values.endDate ?? (eventRecord.endDate as Date);
    if (eventRecord.isCreating) {
      const resource = resourceRecords?.[0] ?? eventRecord.resource;
      const input = createInput({ ...values, startDate, endDate }, String(resource?.id ?? ''));
      void this.#edit((controller) => controller.create(input), finalize, eventRecord);
      return;
    }
    const id = String(eventRecord.id);
    const known = this.#controller?.known(id);
    if (!known) {
      finalize(false);
      this.#reject({ ok: false, problem: localProblem('not_found', 404), reload: true });
      return;
    }
    const patch = updatePatch(values, {
      bookingTypeId: known.booking_type_id,
      startDate: new Date(known.start),
      endDate: new Date(known.end),
      description: known.description ?? null,
      resources: known.resources.map((allocation) => ({
        resource_id: allocation.resource_id,
        amount: allocation.amount ?? null,
      })),
    });
    if (Object.keys(patch).length === 0) {
      finalize(true);
      return;
    }
    void this.#edit((controller) => controller.update(id, patch), finalize);
  };

  #onDelete = ({ eventRecords, context }: { eventRecords: EventModel[]; context: DeleteContext }): boolean => {
    const [record] = eventRecords;
    if (eventRecords.length !== 1 || !record || isBusy(record)) return false;
    if (record.isCreating) return true; // still being drawn: not on the server yet
    const id = String(record.id);
    const controller = this.#controller;
    if (!controller) return false;
    this.#pendingEdits++;
    void controller
      .remove(id)
      .then((result) => {
        context.finalize(result.ok);
        if (result.ok) emit(this, 'os-booking-deleted', { id });
        else this.#reject(result);
      })
      .finally(() => this.#editDone());
    return false;
  };

  /**
   * Sends one edit, then lets Bryntum keep or revert it, then brings the stores in line with the server's answer.
   * `provisional` is the bar a new booking was drawn as; it gives way to the saved booking.
   */
  async #edit(
    send: (controller: TimelineController) => Promise<EditResult>,
    finalize: (ok: boolean) => void,
    provisional?: EventModel,
  ): Promise<void> {
    const controller = this.#controller;
    if (!controller) {
      finalize(false);
      return;
    }
    this.#pendingEdits++;
    try {
      const result = await send(controller);
      finalize(result.ok);
      if (!result.ok) {
        this.#reject(result);
        return;
      }
      const { warnings: _warnings, ...booking } = result.booking;
      this.#applyBooking(booking, provisional);
      this.#warn(result.warnings);
      emit(this, 'os-booking-saved', {
        booking: result.booking,
        warnings: result.warnings,
        created: provisional !== undefined,
      });
    } catch (error) {
      finalize(false);
      this.#reject({ ok: false, problem: localProblem('unknown', 0), reload: true });
      console.error(error);
    } finally {
      this.#editDone();
    }
  }

  #editDone(): void {
    this.#pendingEdits--;
    if (this.#pendingEdits > 0 || !this.#deferredLoad) return;
    const kind = this.#deferredLoad;
    this.#deferredLoad = undefined;
    void this.#requestLoad(kind);
  }

  /** The server's version of a booking replaces whatever Bryntum shows for it. */
  #applyBooking(booking: Booking, provisional?: EventModel): void {
    const scheduler = this.#scheduler;
    const controller = this.#controller;
    if (!scheduler || !controller) return;
    const { eventStore, assignmentStore } = scheduler;
    if (provisional && provisional.id !== booking.id) eventStore.remove(provisional);
    const rows = controller.rowsFor(booking);
    const [only, ...others] = rows.assignments;
    const event = { ...rows.event, amount: only && others.length === 0 ? only.amount : null };
    const existing = eventStore.getById(booking.id) as EventModel | undefined;
    if (existing) existing.set(event);
    else eventStore.add(event);
    const wanted = new Map(rows.assignments.map((row) => [row.id, row.resourceId]));
    const stale = (
      assignmentStore.query(
        (record: Model) => String((record as AssignmentModel).eventId) === booking.id,
      ) as AssignmentModel[]
    ).filter((assignment) => wanted.get(String(assignment.id)) !== String(assignment.resourceId));
    if (stale.length > 0) assignmentStore.remove(stale);
    assignmentStore.add(rows.assignments.filter((row) => !assignmentStore.getById(row.id)));
  }

  #warn(warnings: readonly Warning[]): void {
    if (warnings.length === 0) return;
    const text = warnings.map((warning) => this.#t(warning.code, warning.params)).join('\n');
    this.#toasts.show(text, { kind: 'warning', closeLabel: this.#t('ui.close') });
  }

  #reject(failure: Failure): void {
    this.#fail('os-booking-rejected', failure.problem);
    if (!failure.reload) return;
    const editor = this.#scheduler?.features.eventEdit?.editor as
      | { isVisible?: boolean; close?: () => void }
      | undefined;
    if (editor?.isVisible) editor.close?.();
    void this.#requestLoad('reload');
  }

  #fail(type: 'os-booking-rejected' | 'os-error', problem: Problem): void {
    const message = this.#translator.formatProblem(problem);
    this.#toasts.show(message, { kind: 'error', closeLabel: this.#t('ui.close') });
    emit(this, type, { problem, message });
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'os-timeline': OsTimeline;
  }
  interface HTMLElementEventMap {
    'os-booking-saved': CustomEvent<OsTimelineEventMap['os-booking-saved']>;
    'os-booking-deleted': CustomEvent<OsTimelineEventMap['os-booking-deleted']>;
    'os-booking-rejected': CustomEvent<OsTimelineEventMap['os-booking-rejected']>;
    'os-error': CustomEvent<OsTimelineEventMap['os-error']>;
  }
}
