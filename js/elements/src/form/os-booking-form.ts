/**
 * `<os-booking-form>` (M5 spec §4): a form for one booking, new or existing, on any page or in a view's dialog.
 *
 * The form's rules live in `FormModel`, which this element binds to its controls. Dates and times are Bryntum Core's
 * `DateField` and `TimeField`, so their formats follow the locale; everything else is a native control, styled like
 * the timeline's dialogs (docs/bryntum.md: Core's widgets can't be built under happy-dom, and native controls keep the
 * form light, accessible and easy for hosts to drive).
 */
import '@bryntum/core-community/lib/Core/localization/De.js';
import '@bryntum/core-community/lib/Core/localization/EnGb.js';
import { DateField, TimeField } from '@bryntum/core-community';
import {
  createApiClient,
  createTranslator,
  type DaysOf,
  daysOfType,
  defaultRegistry,
  type Edge,
  type FieldEditor,
  type Granularity,
  ImageCache,
  loadServerPlugins,
  messageLanguage,
  NO_SERVER_PLUGINS,
  type PickerValue,
  type Problem,
  pluginMessages,
  type Registry,
  type RemoveResult,
  type SeriesResult,
  type ServerPlugins,
  type StatusAction,
  type StatusResult,
  type Timeline,
  TimelineController,
  type Translator,
  unitLabel,
  waitingText,
  weekStartDay,
} from '@open-scheduler/core';
import { ensureIconFont, sharedSheet, viewSheets } from '../assets';
import { applyBryntumLocale } from '../bryntum-locale';
import { askComment } from '../comment';
import { openDialog } from '../dialog';
import { emit } from '../events';
import { Narrow } from '../narrow';
import type { HeaderSource } from '../options';
import { skipScrollMeasure } from '../scroll-measure';
import { dialogTexts, MENU_ITEMS } from '../status';
import { parseTheme, showTheme, type Theme } from '../theme';
import { feedbackLines, seriesLines } from './feedback';
import { buildField, type FieldSlot } from './fields';
import { type ForChoice, type FormAction, FormModel, type FormSeriesAction } from './model';
import { FORM_ATTRIBUTES, type FormDraft, formInit, parseFormLocale, readFormInit, readFormOptions } from './options';
import { RepeatSection } from './repeat-section';
import { amountShown, matching, type PickerItem, pickerItems, refusalText } from './resources';
import own from './styles.css?inline';
import { Thumbnails } from './thumbs';

/** A view's read and controller, so a form opened from it needn't read again (spec §4.1, §6). */
export interface FormContext {
  readonly controller: TimelineController;
  /** The view's read; without it the form reads one day through the controller. */
  readonly timeline?: Timeline | undefined;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** A picker's date as the local midnight Bryntum's `DateField` shows. */
function localDate(date: string): Date {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const value = new Date(year, month - 1, day);
  value.setFullYear(year);
  return value;
}

function dateText(value: Date): string {
  return `${String(value.getFullYear()).padStart(4, '0')}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

function localTime(time: string): Date {
  const [hours, minutes] = time.split(':').map(Number) as [number, number];
  return new Date(2000, 0, 1, hours, minutes);
}

function timeText(value: Date): string {
  return `${pad(value.getHours())}:${pad(value.getMinutes())}`;
}

/** The start or end controls: a date, with the half of the day or the time of day by the type's granularity. */
interface TimeRow {
  readonly edge: Edge;
  readonly element: HTMLDivElement;
  readonly date: DateField;
  readonly half?: HTMLSelectElement;
  readonly time?: TimeField;
}

export class OsBookingForm extends HTMLElement {
  static readonly observedAttributes: readonly string[] = FORM_ATTRIBUTES;

  readonly #root: ShadowRoot;
  readonly #frame: HTMLFormElement;
  /** Watches the form's width while it's on a page (M5 spec §16.1). */
  #narrow: Narrow | undefined;
  #getHeaders: HeaderSource | undefined;
  #registry: Registry = defaultRegistry;
  #draft: FormDraft | undefined;
  #context: FormContext | undefined;
  #readOnly = false;
  #translator: Translator = createTranslator('en');
  #model: FormModel | undefined;
  #unsubscribe: (() => void) | undefined;
  #token = 0;
  #scheduled = false;
  #warned = false;
  /** The controls, once the form has loaded. */
  #view: FormView | undefined;
  /** @internal Hears the form's title as it changes: a view names the sheet around the form after it. */
  titled: ((title: string) => void) | undefined;

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: 'open' });
    this.#root.adoptedStyleSheets = this.#sheets(parseTheme(this.getAttribute('theme')));
    this.#frame = this.ownerDocument.createElement('form');
    this.#frame.className = 'osf';
    this.#frame.setAttribute('part', 'form');
    this.#frame.noValidate = true;
    this.#frame.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.#save();
    });
    this.#root.append(this.#frame);
    // Escape with a picker open closes the picker only. Caught before Bryntum's field sees it, and kept from the
    // dialog the form may sit in: a picker opened from the keyboard keeps the focus in its field, and the dialog would
    // close on that Escape (docs/bryntum.md).
    this.#root.addEventListener(
      'keydown',
      (event) => {
        if (!(event instanceof KeyboardEvent) || event.key !== 'Escape' || !this.#view?.closePicker()) return;
        event.preventDefault();
        event.stopPropagation();
      },
      { capture: true },
    );
    // Over a number field with the focus, the mouse wheel would change the number: it scrolls instead.
    this.#root.addEventListener(
      'wheel',
      (event) => {
        const over = event.target;
        if (over instanceof HTMLInputElement && over.type === 'number' && this.#root.activeElement === over)
          over.blur();
      },
      { passive: true },
    );
  }

  /** Extra request headers, e.g. `() => ({ Authorization: 'Bearer …' })`. Never put tokens in attributes. */
  get getHeaders(): HeaderSource | undefined {
    return this.#getHeaders;
  }

  set getHeaders(value: HeaderSource | undefined) {
    this.#getHeaders = value;
    this.#schedule();
  }

  /** The UI registry whose field editors and texts the form uses (spec §5.1); `defaultRegistry` unless set. */
  get registry(): Registry {
    return this.#registry;
  }

  set registry(value: Registry | null | undefined) {
    this.#registry = value ?? defaultRegistry;
    this.#schedule();
  }

  /** A partial booking to start a new one from; it wins over the attributes (spec §4.1). */
  get draft(): FormDraft | undefined {
    return this.#draft;
  }

  set draft(value: FormDraft | null | undefined) {
    this.#draft = value ?? undefined;
    this.#schedule();
  }

  /** A view's controller and read, so the form needn't read again (spec §6). */
  get context(): FormContext | undefined {
    return this.#context;
  }

  set context(value: FormContext | null | undefined) {
    this.#context = value ?? undefined;
    this.#schedule();
  }

  /** Show the booking without editing it. */
  get readOnly(): boolean {
    return this.#readOnly;
  }

  set readOnly(value: boolean) {
    this.#readOnly = Boolean(value);
    this.#schedule();
  }

  /** Whether something was entered that closing the form would lose, for a host that asks before it does. */
  get edited(): boolean {
    return this.#model?.edited ?? false;
  }

  /** Whether what was entered is being sent: until the answer, a host keeps the form open. */
  get saving(): boolean {
    return this.#model?.saving ?? false;
  }

  /** The form's model, once it has loaded; for hosts and tests. */
  get model(): FormModel | undefined {
    return this.#model;
  }

  connectedCallback(): void {
    ensureIconFont(this.ownerDocument);
    skipScrollMeasure(this.ownerDocument);
    this.#narrow ??= new Narrow(
      this.#frame,
      (narrow) => this.#frame.classList.toggle('os-narrow', narrow),
      this.#frame.classList.contains('os-narrow'),
    );
    for (const name of ['getHeaders', 'registry', 'draft', 'context', 'readOnly'] as const) this.#upgrade(name);
    this.#schedule();
  }

  disconnectedCallback(): void {
    this.#token++;
    this.#narrow?.disconnect();
    this.#narrow = undefined;
    this.#teardown();
  }

  attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (oldValue === newValue) return;
    if (name === 'theme') {
      // A repaint: the form keeps what the user typed (M5 spec §16.3).
      const theme = parseTheme(newValue);
      showTheme(this.#root, this.#sheets(theme), theme);
      return;
    }
    if (name) this.#schedule();
  }

  /** Bryntum's structure, the theme, the views' rules, then the form's own. */
  #sheets(theme: Theme): CSSStyleSheet[] {
    return [...viewSheets(theme), sharedSheet('form-own', own)];
  }

  /** A property a page set before the element was defined hides its accessor: it goes through the accessor now. */
  #upgrade(name: 'getHeaders' | 'registry' | 'draft' | 'context' | 'readOnly'): void {
    if (!Object.hasOwn(this, name)) return;
    const own = this as unknown as Record<string, unknown>;
    const value = own[name];
    delete own[name];
    own[name] = value;
  }

  /** Several changes in one task build the form once. */
  #schedule(): void {
    if (this.#scheduled) return;
    this.#scheduled = true;
    queueMicrotask(() => {
      this.#scheduled = false;
      if (this.isConnected) void this.#build();
    });
  }

  #teardown(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
    this.#view?.destroy();
    this.#view = undefined;
    this.#model?.dispose();
    this.#model = undefined;
    this.#frame.replaceChildren();
  }

  #t(code: string, params?: Record<string, unknown>): string {
    return this.#translator.t(code, params);
  }

  async #build(): Promise<void> {
    const token = ++this.#token;
    this.#teardown();
    const context = this.#context;
    const read = readFormOptions((name) => this.getAttribute(name));
    if ('missing' in read && !context) {
      if (!this.#warned) console.warn(`<os-booking-form> needs the ${read.missing.join(' and ')} attribute.`);
      this.#warned = true;
      return;
    }
    const options = 'options' in read ? read.options : undefined;
    const locale = parseFormLocale(this.getAttribute('locale'));
    applyBryntumLocale(locale);
    const controller =
      context?.controller ??
      new TimelineController({
        client: createApiClient({
          baseUrl: options?.apiBase ?? '',
          credentials: options?.credentials ?? 'same-origin',
          ...(this.#getHeaders ? { getHeaders: this.#getHeaders } : {}),
        }),
        workspaceId: options?.workspaceId ?? '',
        timeZone: options?.timeZone ?? null,
      });
    const model = new FormModel({
      controller,
      timeline: context?.timeline,
      init: formInit(
        readFormInit((name) => this.getAttribute(name)),
        this.#draft,
      ),
      readOnly: this.#readOnly,
    });
    this.#model = model;
    this.#translator = createTranslator(locale);
    this.#frame.replaceChildren(this.#note(this.#t('ui.form.loading')));
    // The server's plugins: their texts, and the field types they bring (M4 spec §7). Null: they couldn't be read.
    const [plugins] = await Promise.all([loadServerPlugins(controller.client, messageLanguage(locale)), model.load()]);
    if (token !== this.#token) return;
    const wording = {
      ...(controller.zone ? { timeZone: controller.zone } : {}),
      messages: pluginMessages(this.#registry, plugins ?? NO_SERVER_PLUGINS, messageLanguage(locale)),
    };
    this.#translator = createTranslator(locale, wording);
    if (model.state === 'failed') {
      this.#showFailure(model.problem);
      return;
    }
    if (model.emptyNote) {
      // No type yet, or every type is archived: nothing a new booking could be.
      // In a sheet it's the only way out on a phone: the note gets the failure's Close button.
      this.#frame.replaceChildren(this.#note(this.#t(model.emptyNote)), this.#closeButtons());
      return;
    }
    this.#view = new FormView(this.#frame, model, {
      translator: this.#translator,
      inDays: (days) => createTranslator(locale, { ...wording, days }),
      registry: this.#registry,
      serverPlugins: plugins ?? undefined,
      locale,
      host: this.#root,
      close: () => this.#close(),
      titled: (title) => this.titled?.(title),
      acted: (result) => {
        if (result.ok) emit(this, 'os-booking-saved', { booking: result.booking, warnings: [], created: false });
      },
      removed: (result) => {
        if (result.ok) emit(this, 'os-booking-deleted', { id: result.id });
      },
      drafted: (detail) => emit(this, 'os-draft-change', detail),
      seriesActed: (result) => {
        if (result.ok) emit(this, 'os-series-saved', { series: result.series, created: false });
      },
      seriesRemoved: (result) => {
        if (result.ok) emit(this, 'os-series-deleted', { id: result.id });
      },
    });
    this.#unsubscribe = model.subscribe(() => this.#view?.sync());
  }

  #note(text: string): HTMLParagraphElement {
    const note = this.ownerDocument.createElement('p');
    note.className = 'osf-note';
    note.textContent = text;
    return note;
  }

  #showFailure(problem: Problem | undefined): void {
    const message = problem ? this.#translator.formatProblem(problem) : '';
    const error = this.ownerDocument.createElement('p');
    error.className = 'osf-error';
    error.setAttribute('role', 'alert');
    error.textContent = message;
    this.#frame.replaceChildren(error, this.#closeButtons());
    if (problem) emit(this, 'os-error', { problem, message });
  }

  /** A row with one button, Close, for a form that shows a message instead of its fields. */
  #closeButtons(): HTMLDivElement {
    const buttons = this.ownerDocument.createElement('div');
    buttons.className = 'osf-buttons';
    const close = this.ownerDocument.createElement('button');
    close.type = 'button';
    close.textContent = this.#t('ui.close');
    close.addEventListener('click', () => this.#close());
    buttons.append(close);
    return buttons;
  }

  #close(): void {
    emit(this, 'os-close', {});
  }

  async #save(): Promise<void> {
    const model = this.#model;
    if (model?.state !== 'ready' || model.readOnly || model.saving || !model.complete || !model.changed) return;
    const result = await model.save();
    if (!result.ok) return;
    if ('series' in result) emit(this, 'os-series-saved', { series: result.series, created: result.created });
    else
      emit(this, 'os-booking-saved', { booking: result.booking, warnings: result.warnings, created: result.created });
  }
}

interface ViewOptions {
  readonly translator: Translator;
  /** The same one for a type booked in days: a span of them reads as days. */
  readonly inDays: (days: DaysOf) => Translator;
  readonly registry: Registry;
  /** Undefined when they couldn't be read. */
  readonly serverPlugins: ServerPlugins | undefined;
  /** The form's locale tag: formats, and the date pickers' first day of the week. */
  readonly locale: string;
  /** Where the dialogs open: the element's shadow root. */
  readonly host: ShadowRoot;
  readonly close: () => void;
  /** The form's title changed. */
  readonly titled: (title: string) => void;
  /** A status change's answer. */
  readonly acted: (result: StatusResult) => void;
  readonly removed: (result: RemoveResult) => void;
  /** The draft's type or picked resources changed (`os-draft-change`). */
  readonly drafted: (detail: { bookingType: string | null; resources: string[] }) => void;
  /** A series status change's answer. */
  readonly seriesActed: (result: SeriesResult) => void;
  readonly seriesRemoved: (result: RemoveResult) => void;
}

/** The status buttons' texts (spec §4.6): the menu's, and Delete. */
const ACTION_TEXTS: Readonly<Record<FormAction, string>> = {
  approve: MENU_ITEMS.approve.text,
  decline: MENU_ITEMS.decline.text,
  cancel: MENU_ITEMS.cancel.text,
  check_out: 'ui.check_out',
  return: 'ui.return',
  delete: 'ui.form.delete',
};

/** The series' buttons' texts (spec §7.3). */
const SERIES_TEXTS: Readonly<Record<FormSeriesAction, string>> = {
  approve: MENU_ITEMS.approve.text,
  decline: MENU_ITEMS.decline.text,
  cancel: 'ui.form.cancel_series',
  delete: 'ui.form.delete_series',
};

/** The series' comment dialogs' titles: they act on every date that hasn't started. */
const SERIES_TITLES: Readonly<Record<StatusAction, string>> = {
  approve: 'ui.form.approve_series_title',
  decline: 'ui.form.decline_series_title',
  cancel: 'ui.form.cancel_series_title',
};

/**
 * A custom field's editor on Bryntum's `DateField`, so its format follows the locale as the times do, and its picker
 * starts weeks on `weekStart` (M5 spec §15.2). Its input is named `label` through `ariaLabel` (Bryntum renders the
 * input again, dropping attributes set on it); the holder is a group, so the caption and the error that the form ties
 * to it name and describe it.
 */
function dateEditor(label: string, readOnly: boolean, document: Document, weekStart: number): FieldEditor {
  const element = document.createElement('div');
  element.className = 'osf-cell';
  element.setAttribute('role', 'group');
  const listeners = new Set<() => void>();
  const field = new DateField({
    appendTo: element,
    clearable: true,
    ariaLabel: label,
    readOnly,
    weekStartDay: weekStart,
    onChange: ({ userAction }: { userAction?: boolean }) => {
      if (userAction) for (const listener of listeners) listener();
    },
  });
  return {
    element,
    get value() {
      return field.value instanceof Date ? dateText(field.value) : null;
    },
    set value(value: unknown) {
      if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) field.value = localDate(value);
      else field.clear();
    },
    focus: () => field.focus(),
    onChange: (listener) => listeners.add(listener),
    destroy: () => field.destroy(),
  };
}

/** The form's controls, bound to its model. */
class FormView {
  /** The resource list's pictures, fetched as rows show; revoked on destroy. */
  #images: ImageCache | undefined;
  #thumbs: Thumbnails | undefined;
  readonly #model: FormModel;
  readonly #translator: Translator;
  #days: { readonly zone: string; readonly translator: Translator } | undefined;
  #inDays: { readonly days: DaysOf; readonly translator: Translator } | undefined;
  readonly #view: ViewOptions;
  readonly #document: Document;
  #items: PickerItem[];
  /** The type the picker's items are for: they're made again when it changes (M10 spec §3.6). */
  #itemsType: string;
  readonly #swatch: HTMLSpanElement;
  readonly #title: HTMLHeadingElement;
  readonly #type: HTMLSelectElement;
  readonly #search: HTMLInputElement;
  readonly #list: HTMLDivElement;
  readonly #options = new Map<string, HTMLInputElement>();
  /** Each resource's mark that an `allowed_users` rule refuses the booking's user (M8 spec §2.5). */
  readonly #refusals = new Map<string, HTMLSpanElement>();
  /** The type and resources `drafted` last told, as JSON. */
  #reported = '';
  readonly #amounts: HTMLDivElement;
  #amountKey = '';
  readonly #times: HTMLFieldSetElement;
  #rows: TimeRow[] = [];

  /** Closes a date or time picker that's open; whether one was. */
  closePicker(): boolean {
    const open = this.#rows
      .flatMap((row): (DateField | TimeField)[] => [row.date, ...(row.time ? [row.time] : [])])
      .find((field) => field.element.classList.contains('b-open'));
    open?.hidePicker();
    return open !== undefined || this.#repeat.closePicker();
  }
  #granularity: Granularity | undefined;
  readonly #zoneNote: HTMLParagraphElement;
  readonly #begunNote: HTMLParagraphElement;
  readonly #forField: HTMLLabelElement;
  readonly #for: HTMLSelectElement;
  #forKey = '';
  readonly #confirmField: HTMLDivElement;
  readonly #confirm: HTMLInputElement;
  /** A 403 while "Confirm now" is ticked: the user may not confirm this booking (spec §4.3 item 5). */
  readonly #confirmError: HTMLParagraphElement;
  /** "Tentative" (M8 spec §7.1). */
  readonly #tentativeField: HTMLDivElement;
  readonly #tentative: HTMLInputElement;
  readonly #fields: HTMLDivElement;
  #slots: FieldSlot[] = [];
  #fieldsKey = '';
  readonly #description: HTMLTextAreaElement;
  readonly #repeat: RepeatSection;
  /** An occurrence's note that it belongs to a series, with "Edit the series" (spec §7.3). */
  readonly #occurrence: HTMLDivElement;
  /** The stage a request waits at (M8 spec §3.5). */
  readonly #waiting: HTMLParagraphElement;
  /** Why a stored booking's controls are greyed out: the user can't change it. */
  readonly #readOnlyNote: HTMLParagraphElement;
  readonly #feedback: HTMLDivElement;
  readonly #lines: HTMLDivElement;
  readonly #backToApproval: HTMLParagraphElement;
  readonly #overrideField: HTMLLabelElement;
  /** "End the booking now", beside Return before the end. */
  readonly #releaseField: HTMLLabelElement;
  readonly #release: HTMLInputElement;
  readonly #override: HTMLInputElement;
  readonly #save: HTMLButtonElement;
  readonly #actions = new Map<FormAction, HTMLButtonElement>();
  readonly #seriesActions = new Map<FormSeriesAction, HTMLButtonElement>();

  constructor(frame: HTMLFormElement, model: FormModel, view: ViewOptions) {
    this.#model = model;
    this.#translator = view.translator;
    this.#view = view;
    const { translator, close } = view;
    this.#document = frame.ownerDocument;
    const t = (code: string) => translator.t(code);
    this.#itemsType = model.draft.bookingTypeId;
    this.#items = this.#pickable();
    this.#images = new ImageCache(model.controller.client);
    this.#thumbs = new Thumbnails(this.#images);

    const head = this.#el('div', 'osf-head');
    this.#swatch = this.#el('span', 'osf-swatch');
    this.#title = this.#el('h2');
    head.append(this.#swatch, this.#title);

    const typeField = this.#labelled(t('ui.type'));
    this.#type = this.#el('select');
    this.#type.name = 'type';
    // Archived types aren't offered, but a stored booking keeps its own (M8 spec §7.3).
    for (const type of model.pickableTypes) {
      const option = this.#el('option');
      option.value = type.id;
      option.textContent =
        type.archived === true ? translator.t('ui.form.archived_type', { name: type.name }) : type.name;
      this.#type.append(option);
    }
    this.#type.addEventListener('change', () => model.setType(this.#type.value));
    typeField.append(this.#type);

    const resources = this.#fieldset(t('ui.form.resources'), 'osf-resources');
    this.#search = this.#el('input');
    this.#search.type = 'search';
    this.#search.placeholder = t('ui.form.search');
    this.#search.setAttribute('aria-label', t('ui.form.search'));
    this.#search.addEventListener('input', () => this.#filter());
    this.#search.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') event.preventDefault(); // it filters as you type; Enter never saves from here
    });
    this.#list = this.#el('div', 'osf-list');
    this.#list.setAttribute('role', 'group');
    this.#list.setAttribute('aria-label', t('ui.form.resources'));
    for (const item of this.#items) this.#list.append(this.#option(item));
    this.#amounts = this.#el('div', 'osf-amounts');
    resources.append(this.#search, this.#list, this.#amounts);

    this.#times = this.#fieldset(t('ui.form.when'), 'osf-when');
    this.#zoneNote = this.#el('p', 'osf-note');
    this.#begunNote = this.#el('p', 'osf-note');
    this.#begunNote.textContent = t('ui.form.series_begun');

    this.#forField = this.#labelled(t('ui.form.for'));
    this.#for = this.#el('select');
    this.#for.name = 'booked-for';
    this.#for.addEventListener('change', () => {
      const choice = this.#model.forChoices[Number(this.#for.value)];
      if (choice) this.#model.setBookedFor(choice.value);
    });
    this.#forField.append(this.#for);

    this.#confirmField = this.#el('div', 'osf-confirm');
    const confirmLabel = this.#el('label', 'osf-check');
    this.#confirm = this.#el('input');
    this.#confirm.type = 'checkbox';
    this.#confirm.name = 'confirm';
    this.#confirm.addEventListener('change', () => model.setConfirm(this.#confirm.checked));
    const confirmText = this.#el('span');
    confirmText.textContent = t('ui.form.confirm_now');
    confirmLabel.append(this.#confirm, confirmText);
    this.#confirmError = this.#el('p', 'osf-error');
    this.#confirmError.id = 'osf-confirm-error';
    this.#confirmError.hidden = true;
    this.#confirm.setAttribute('aria-describedby', this.#confirmError.id);
    this.#confirmField.append(confirmLabel, this.#confirmError);

    this.#tentativeField = this.#el('div', 'osf-tentative');
    const tentativeLabel = this.#el('label', 'osf-check');
    this.#tentative = this.#el('input');
    this.#tentative.type = 'checkbox';
    this.#tentative.name = 'tentative';
    this.#tentative.addEventListener('change', () => model.setTentative(this.#tentative.checked));
    const tentativeText = this.#el('span');
    tentativeText.textContent = t('ui.form.tentative');
    tentativeLabel.append(this.#tentative, tentativeText);
    this.#tentativeField.append(tentativeLabel);

    this.#fields = this.#el('div', 'osf-fields');

    const descriptionField = this.#labelled(t('ui.description'));
    this.#description = this.#el('textarea');
    this.#description.name = 'description';
    this.#description.rows = 3;
    this.#description.addEventListener('input', () => model.setDescription(this.#description.value));
    descriptionField.append(this.#description);

    this.#repeat = new RepeatSection(model, { translator, locale: view.locale, document: this.#document });
    this.#waiting = this.#el('p', 'osf-note osf-waiting');
    this.#readOnlyNote = this.#el('p', 'osf-note osf-read-only');
    this.#occurrence = this.#el('div', 'osf-occurrence');
    const occurrenceText = this.#el('p', 'osf-note');
    occurrenceText.textContent = t('ui.form.occurrence_note');
    const editSeries = this.#el('button');
    editSeries.type = 'button';
    editSeries.name = 'edit-series';
    editSeries.textContent = t('ui.form.edit_series');
    editSeries.addEventListener('click', () => void model.editSeries());
    this.#occurrence.append(occurrenceText, editSeries);

    // What the last check or save said (spec §4.5): lines, then the back-to-approval note and "Save anyway".
    this.#feedback = this.#el('div', 'osf-feedback');
    this.#lines = this.#el('div', 'osf-lines');
    this.#lines.setAttribute('role', 'status');
    this.#backToApproval = this.#el('p', 'osf-note');
    this.#backToApproval.textContent = t('ui.form.back_to_approval');
    this.#overrideField = this.#el('label', 'osf-check');
    this.#override = this.#el('input');
    this.#override.type = 'checkbox';
    this.#override.name = 'override';
    this.#override.addEventListener('change', () => model.setOverride(this.#override.checked));
    const overrideText = this.#el('span');
    overrideText.textContent = t('ui.form.save_anyway');
    this.#overrideField.append(this.#override, overrideText);
    this.#feedback.append(this.#lines, this.#backToApproval, this.#overrideField);

    const buttons = this.#el('div', 'osf-buttons');
    this.#save = this.#el('button', 'osf-primary');
    this.#save.type = 'submit';
    this.#save.name = 'save';
    buttons.append(this.#save);
    this.#releaseField = this.#el('label', 'osf-check');
    this.#release = this.#el('input');
    this.#release.type = 'checkbox';
    this.#release.name = 'release';
    const releaseText = this.#el('span');
    releaseText.textContent = t('ui.return_release');
    this.#releaseField.append(this.#release, releaseText);
    for (const action of ['approve', 'decline', 'cancel', 'check_out', 'return', 'delete'] as const) {
      const button = this.#el('button');
      button.type = 'button';
      button.name = action;
      button.textContent = t(ACTION_TEXTS[action]);
      button.addEventListener('click', () => void this.#act(action));
      this.#actions.set(action, button);
      buttons.append(button);
      if (action === 'return') buttons.append(this.#releaseField);
    }
    for (const action of ['approve', 'decline', 'cancel', 'delete'] as const) {
      const button = this.#el('button');
      button.type = 'button';
      button.name = `${action}-series`;
      button.textContent = t(SERIES_TEXTS[action]);
      button.addEventListener('click', () => void this.#actOnSeries(action));
      this.#seriesActions.set(action, button);
      buttons.append(button);
    }
    const closeButton = this.#el('button');
    closeButton.type = 'button';
    closeButton.name = 'close';
    closeButton.textContent = t('ui.close');
    closeButton.addEventListener('click', close);
    buttons.append(closeButton);

    frame.replaceChildren(
      head,
      this.#readOnlyNote,
      this.#waiting,
      this.#occurrence,
      typeField,
      resources,
      this.#times,
      this.#forField,
      this.#confirmField,
      this.#tentativeField,
      this.#fields,
      descriptionField,
      this.#repeat.element,
      this.#feedback,
      buttons,
    );
    this.sync();
  }

  #t(code: string, params?: Record<string, unknown>): string {
    return this.#translator.t(code, params);
  }

  #el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string): HTMLElementTagNameMap[K] {
    const element = this.#document.createElement(tag);
    if (className) element.className = className;
    return element;
  }

  #labelled(text: string): HTMLLabelElement {
    const label = this.#el('label', 'osf-field');
    const caption = this.#el('span');
    caption.textContent = text;
    label.append(caption);
    return label;
  }

  #fieldset(legend: string, className: string): HTMLFieldSetElement {
    const fieldset = this.#el('fieldset', className);
    const caption = this.#el('legend');
    caption.textContent = legend;
    fieldset.append(caption);
    return fieldset;
  }

  #option(item: PickerItem): HTMLElement {
    if (item.kind === 'group') {
      const heading = this.#el('div', 'osf-heading');
      heading.dataset.id = item.id;
      heading.style.setProperty('--depth', String(item.depth));
      heading.textContent = item.name;
      return heading;
    }
    const label = this.#el('label', 'osf-option');
    label.dataset.id = item.id;
    label.style.setProperty('--depth', String(item.depth));
    const box = this.#el('input');
    box.type = 'checkbox';
    box.value = item.id;
    box.addEventListener('change', () => this.#pickResources());
    this.#options.set(item.id, box);
    const name = this.#el('span');
    name.textContent = item.name;
    const refused = this.#el('span', 'osf-refused');
    refused.hidden = true;
    this.#refusals.set(item.id, refused);
    label.append(box, name, refused);
    if (item.image) this.#thumbs?.add(label, item.image);
    return label;
  }

  /** `os-draft-change` when the type or the picked resources differ from what the host last heard. */
  #reportDraft(): void {
    const draft = this.#model.draft;
    const detail = { bookingType: draft.bookingTypeId || null, resources: draft.resources.map((r) => r.resourceId) };
    const key = JSON.stringify(detail);
    if (key === this.#reported) return;
    this.#reported = key;
    this.#view.drafted(detail);
  }

  /** The picked resources: those picked before keep their place, new ones go last. */
  #pickResources(): void {
    const picked = new Set([...this.#options].filter(([, box]) => box.checked).map(([id]) => id));
    const kept = this.#model.draft.resources.map((r) => r.resourceId).filter((id) => picked.has(id));
    const added = [...picked].filter((id) => !kept.includes(id));
    this.#model.setResources([...kept, ...added]);
  }

  /** The picker's items for the draft's type: the resources of the types it books, and those the draft holds. */
  #pickable(): PickerItem[] {
    const model = this.#model;
    const held = model.draft.resources.map((r) => r.resourceId);
    return pickerItems(model.timeline, model.type?.resource_type_ids ?? [], held);
  }

  /** The picker's list again, when the type changed. */
  #relist(): void {
    if (this.#itemsType === this.#model.draft.bookingTypeId) return;
    this.#itemsType = this.#model.draft.bookingTypeId;
    this.#items = this.#pickable();
    this.#options.clear();
    this.#refusals.clear();
    this.#list.replaceChildren(...this.#items.map((item) => this.#option(item)));
    this.#filter();
  }

  #filter(): void {
    const shown = new Set(matching(this.#items, this.#search.value).map((item) => item.id));
    for (const element of this.#list.children) {
      if (element instanceof HTMLElement) element.hidden = !shown.has(element.dataset.id ?? '');
    }
  }

  /** The model's state, on the controls. */
  sync(): void {
    const model = this.#model;
    const draft = model.draft;
    const type = model.type;
    const readOnly = model.readOnly;
    this.#swatch.style.setProperty('--osf-type-color', type?.color ?? 'transparent');
    const title = this.#t(
      model.isSeries ? 'ui.form.series_title' : model.stored ? 'ui.form.edit_title' : 'ui.form.new_title',
    );
    if (this.#title.textContent !== title) {
      this.#title.textContent = title;
      this.#view.titled(title);
    }
    this.#occurrence.hidden = model.occurrenceOf === undefined || model.saving;
    this.#waiting.textContent = waitingText(model.waiting, (code, params) => this.#t(code, params));
    this.#waiting.hidden = model.waiting === null;
    const readOnlyNote = model.readOnlyNote;
    this.#readOnlyNote.hidden = readOnlyNote === undefined;
    this.#readOnlyNote.textContent = readOnlyNote ? this.#t(readOnlyNote) : '';
    this.#type.value = draft.bookingTypeId;
    this.#type.disabled = readOnly || model.isSeries; // a series keeps its type (spec §7.3)
    this.#relist();
    this.#search.disabled = readOnly;
    const picked = new Set(draft.resources.map((r) => r.resourceId));
    for (const [id, box] of this.#options) {
      box.checked = picked.has(id);
      box.disabled = readOnly; // never for a refusal: someone allowed may override the rule
    }
    for (const [id, mark] of this.#refusals) {
      const code = refusalText(model.refused.get(id));
      mark.hidden = code === undefined;
      mark.textContent = code === undefined ? '' : this.#t(code);
      mark.parentElement?.classList.toggle('osf-option-refused', code !== undefined);
    }
    this.#syncAmounts();
    this.#syncTimes();
    this.#syncFor();
    this.#confirmField.hidden = !model.showConfirm;
    this.#confirm.checked = draft.confirm;
    this.#confirm.disabled = readOnly;
    this.#tentativeField.hidden = !model.showTentative;
    this.#tentative.checked = draft.tentative;
    this.#tentative.disabled = readOnly;
    this.#syncFields();
    const text = draft.description ?? '';
    if (this.#description.value !== text && !this.#focused(this.#description)) this.#description.value = text;
    this.#description.readOnly = readOnly;
    this.#repeat.sync();
    this.#syncFeedback();
    this.#reportDraft();
    this.#save.hidden = readOnly;
    this.#save.textContent = this.#t(model.saveLabel);
    this.#save.disabled = model.saving || !model.complete || !model.changed;
    const offered = new Set(model.statusActions);
    for (const [action, button] of this.#actions) {
      button.hidden = !offered.has(action);
      button.disabled = model.saving;
    }
    this.#releaseField.hidden = !model.releasable;
    this.#release.disabled = model.saving;
    if (this.#releaseField.hidden) this.#release.checked = false;
    const seriesOffered = new Set(model.seriesActions);
    for (const [action, button] of this.#seriesActions) {
      button.hidden = !seriesOffered.has(action);
      button.disabled = model.saving;
    }
  }

  /** A series button (spec §7.3): Approve, Decline and Cancel ask for a comment; Delete asks to confirm. */
  async #actOnSeries(action: FormSeriesAction): Promise<void> {
    const model = this.#model;
    const { host } = this.#view;
    if (action === 'delete') {
      const answer = await openDialog(host, {
        title: this.#t('ui.form.delete_series_title'),
        actions: [
          { id: 'back', text: this.#t('ui.back') },
          { id: 'delete', text: this.#t('ui.form.delete_series'), primary: true },
        ],
      });
      if (answer === 'delete') this.#view.seriesRemoved(await model.removeSeries());
      return;
    }
    const asked = await askComment(host, {
      ...dialogTexts(action, (code) => this.#t(code)),
      ...this.#unsavedNote(),
      title: this.#t(SERIES_TITLES[action]),
      confirm: this.#t(SERIES_TEXTS[action]),
    });
    if (asked) this.#view.seriesActed(await model.actSeries(action, asked.comment));
  }

  /** The comment dialog's note while the form has changes it hasn't saved: the action drops them. */
  #unsavedNote(): { note?: string } {
    return this.#model.changed ? { note: this.#t('ui.form.unsaved_dropped') } : {};
  }

  /**
   * A status button (spec §4.6): Approve, Decline and Cancel booking ask for a comment, as the timeline's menu does,
   * and so do Check out and Return, for the handover's history ("returned with a scratch"); Return ends the booking
   * now if "End the booking now" is ticked. Delete asks to confirm. Each dialog says when unsaved changes would go.
   */
  async #act(action: FormAction): Promise<void> {
    const model = this.#model;
    const { host } = this.#view;
    if (action === 'check_out' || action === 'return') {
      const release = action === 'return' && this.#release.checked && !this.#releaseField.hidden;
      const asked = await askComment(host, {
        ...dialogTexts(action, (code) => this.#t(code)),
        ...this.#unsavedNote(),
      });
      if (!asked) return;
      const body = { ...(asked.comment ? { comment: asked.comment } : {}), ...(release ? { release } : {}) };
      this.#view.acted(await model.handover(action, body));
      return;
    }
    if (action === 'delete') {
      const answer = await openDialog(host, {
        title: this.#t('ui.form.delete_title'),
        actions: [
          { id: 'back', text: this.#t('ui.back') },
          { id: 'delete', text: this.#t('ui.form.delete'), primary: true },
        ],
      });
      if (answer === 'delete') this.#view.removed(await model.remove());
      return;
    }
    const asked = await askComment(host, { ...dialogTexts(action, (code) => this.#t(code)), ...this.#unsavedNote() });
    if (asked) this.#view.acted(await model.act(action, asked.comment));
  }

  /** One row per picked resource with something to choose (spec §4.3 item 2): a number, or its full capacity. */
  #syncAmounts(): void {
    const model = this.#model;
    const resources = new Map(model.timeline.resources.map((resource) => [resource.id, resource]));
    const units = new Map(model.timeline.resource_types.map((type) => [type.id, type]));
    const rows = model.draft.resources.flatMap((allocation) => {
      const resource = resources.get(allocation.resourceId);
      return resource && amountShown(resource, model.type) ? [{ allocation, resource }] : [];
    });
    const key = `${rows.map(({ resource }) => resource.id).join(',')}|${model.readOnly}`;
    if (key !== this.#amountKey) {
      this.#amountKey = key;
      this.#amounts.replaceChildren(
        ...rows.map(({ resource }) => {
          const row = this.#el('div', 'osf-amount');
          row.dataset.id = resource.id;
          const name = this.#el('span');
          name.textContent = resource.name;
          const amount = this.#el('input');
          amount.type = 'number';
          amount.name = 'amount';
          amount.min = '0';
          amount.step = 'any';
          amount.setAttribute('aria-label', `${this.#t('ui.amount')}: ${resource.name}`);
          amount.disabled = model.readOnly;
          amount.addEventListener('input', () => {
            const value = amount.valueAsNumber;
            if (Number.isFinite(value)) model.setAmount(resource.id, value);
          });
          const unit = this.#el('span');
          unit.className = 'osf-unit';
          const fullLabel = this.#el('label');
          const full = this.#el('input');
          full.type = 'checkbox';
          full.name = 'full';
          full.disabled = model.readOnly;
          full.addEventListener('change', () => {
            const fallback = Number.isFinite(amount.valueAsNumber) ? amount.valueAsNumber : resource.capacity;
            model.setAmount(resource.id, full.checked ? null : fallback);
          });
          const fullText = this.#el('span');
          fullText.textContent = this.#t('ui.full_capacity');
          fullLabel.append(full, fullText);
          row.append(name, amount, unit, fullLabel);
          return row;
        }),
      );
    }
    for (const { allocation, resource } of rows) {
      const row = this.#amounts.querySelector<HTMLElement>(`[data-id="${CSS.escape(resource.id)}"]`);
      const amount = row?.querySelector<HTMLInputElement>('input[name="amount"]');
      const full = row?.querySelector<HTMLInputElement>('input[name="full"]');
      if (!amount || !full) continue;
      const type = units.get(resource.resource_type_id);
      const unit = row?.querySelector('.osf-unit');
      const number = allocation.amount ?? resource.capacity;
      if (unit) unit.textContent = type ? unitLabel(type, this.#translator.locale, number) : '';
      full.checked = allocation.amount === null;
      amount.disabled = model.readOnly || allocation.amount === null;
      if (allocation.amount !== null && amount.valueAsNumber !== allocation.amount && !this.#focused(amount)) {
        amount.value = String(allocation.amount);
      }
      if (allocation.amount === null) amount.value = '';
    }
  }

  #focused(element: Element): boolean {
    const root = element.getRootNode();
    return (root instanceof ShadowRoot || root instanceof Document) && root.activeElement === element;
  }

  /** The start and end controls; built again when the granularity changes. */
  #syncTimes(): void {
    const model = this.#model;
    const granularity = model.type?.granularity ?? 'any';
    if (granularity !== this.#granularity) {
      this.#granularity = granularity;
      for (const row of this.#rows) this.#destroyRow(row);
      this.#rows = (['start', 'end'] as const).map((edge) => this.#timeRow(edge, granularity));
      this.#times.append(...this.#rows.map((row) => row.element), this.#zoneNote, this.#begunNote);
    }
    for (const row of this.#rows) {
      const value = model.picker(row.edge);
      const date = localDate(value.date);
      if (!(row.date.value instanceof Date) || dateText(row.date.value) !== value.date) row.date.value = date;
      row.date.readOnly = model.readOnly;
      if (row.half) {
        row.half.value = value.half ?? 'am';
        row.half.disabled = model.readOnly;
      }
      if (row.time && value.time !== undefined) {
        if (!(row.time.value instanceof Date) || timeText(row.time.value) !== value.time) {
          row.time.value = localTime(value.time);
        }
        row.time.readOnly = model.readOnly;
      }
    }
    const zone = model.zoneNote;
    this.#zoneNote.hidden = zone === undefined;
    this.#begunNote.hidden = !model.seriesBegun;
    this.#zoneNote.textContent = zone === undefined ? '' : this.#t('ui.form.zone_note', { zone });
  }

  #timeRow(edge: Edge, granularity: Granularity): TimeRow {
    const element = this.#el('div', 'osf-time');
    element.dataset.edge = edge;
    const caption = this.#el('span');
    const days = granularity === 'day';
    caption.textContent = this.#t(
      edge === 'start' ? (days ? 'ui.form.first_day' : 'ui.form.start') : days ? 'ui.form.last_day' : 'ui.form.end',
    );
    // Each control in a holder of its own: Bryntum renders into its holder, so the order never depends on when.
    const dateHolder = this.#el('div', 'osf-cell');
    const partHolder = this.#el('div', 'osf-cell');
    element.append(caption, dateHolder, partHolder);
    const changed = ({ userAction }: { userAction?: boolean }) => {
      if (userAction) this.#picked(edge);
    };
    // Named through `ariaLabel`: Bryntum renders the input again on a change, dropping attributes set on it. The date
    // takes the caption, the half of the day or the time a name of its own.
    const label = caption.textContent;
    const start = edge === 'start';
    const date = new DateField({
      appendTo: dateHolder,
      cls: 'osf-date',
      clearable: false,
      ariaLabel: label,
      weekStartDay: weekStartDay(this.#view.locale),
      onChange: changed,
    });
    let half: HTMLSelectElement | undefined;
    let time: TimeField | undefined;
    if (granularity === 'half_day') {
      half = this.#el('select');
      half.name = `${edge}-half`;
      half.setAttribute('aria-label', this.#t(start ? 'ui.form.start_half' : 'ui.form.end_half'));
      for (const [value, code] of [
        ['am', 'ui.form.morning'],
        ['pm', 'ui.form.afternoon'],
      ] as const) {
        const option = this.#el('option');
        option.value = value;
        option.textContent = this.#t(code);
        half.append(option);
      }
      half.addEventListener('change', () => this.#picked(edge));
      partHolder.append(half);
    } else if (granularity !== 'day') {
      const step = granularity === 'minute' ? `${this.#model.type?.minute_step ?? 1}m` : '15m';
      time = new TimeField({
        appendTo: partHolder,
        cls: 'osf-clock',
        step,
        clearable: false,
        ariaLabel: this.#t(start ? 'ui.form.start_time' : 'ui.form.end_time'),
        onChange: changed,
      });
    }
    return { edge, element, date, ...(half ? { half } : {}), ...(time ? { time } : {}) };
  }

  /** What a row's controls show, to the model. */
  #picked(edge: Edge): void {
    const row = this.#rows.find((candidate) => candidate.edge === edge);
    if (!row || !(row.date.value instanceof Date)) return;
    const value: PickerValue = {
      date: dateText(row.date.value),
      ...(row.half ? { half: row.half.value === 'pm' ? 'pm' : 'am' } : {}),
      ...(row.time ? (row.time.value instanceof Date ? { time: timeText(row.time.value) } : { time: '00:00' }) : {}),
    };
    this.#model.setPicker(edge, value);
  }

  #destroyRow(row: TimeRow): void {
    row.date.destroy();
    row.time?.destroy();
    row.element.remove();
  }

  /** "For" (spec §4.3 item 4): its choices, built again when they change. */
  #syncFor(): void {
    const model = this.#model;
    this.#forField.hidden = !model.showFor;
    if (!model.showFor) return;
    const choices = model.forChoices;
    const key = JSON.stringify(choices);
    if (key !== this.#forKey) {
      this.#forKey = key;
      this.#for.replaceChildren(
        ...choices.map((choice: ForChoice, index) => {
          const option = this.#el('option');
          option.value = String(index);
          option.textContent = 'code' in choice ? this.#t(choice.code) : choice.label;
          return option;
        }),
      );
    }
    const current = model.bookedFor;
    this.#for.value = String(choices.findIndex((choice) => choice.value === current));
    this.#for.disabled = model.readOnly;
  }

  /** The custom fields (spec §4.3 item 6): one editor each, built again when the type or what's hidden changes. */
  #syncFields(): void {
    const model = this.#model;
    const defs = model.fieldDefs;
    const key = [model.type?.id ?? '', defs.map((def) => def.key).join(','), model.readOnly, model.revision].join('|');
    if (key === this.#fieldsKey) return;
    this.#fieldsKey = key;
    for (const slot of this.#slots) slot.destroy();
    const context = {
      locale: this.#view.locale,
      translator: this.#translator,
      t: (code: string, params?: Readonly<Record<string, unknown>>) => this.#translator.t(code, params),
      readOnly: model.readOnly,
    };
    this.#slots = defs.map((def) =>
      buildField(def, {
        registry: this.#view.registry,
        serverPlugins: this.#view.serverPlugins,
        initial: model.draft.fields[def.key],
        context,
        document: this.#document,
        resources: model.timeline.resources,
        builtins: {
          date: (field, { readOnly }, document) =>
            dateEditor(field.label, readOnly, document, weekStartDay(this.#view.locale)),
        },
      }),
    );
    this.#fields.replaceChildren(
      ...this.#slots.map((slot) => {
        const row = this.#el('div', 'osf-field');
        row.dataset.key = slot.def.key;
        const caption = this.#el('span');
        caption.id = `osf-field-${slot.def.key}`;
        caption.textContent = slot.def.label;
        if (slot.def.required) {
          const mark = this.#el('span', 'osf-required');
          mark.textContent = ' *';
          mark.title = this.#t('ui.form.required');
          caption.append(mark);
          slot.editor.element.setAttribute('aria-required', 'true');
        }
        slot.editor.element.setAttribute('aria-labelledby', caption.id);
        row.append(caption, slot.editor.element);
        if (slot.def.description) {
          const description = this.#el('p', 'osf-note osf-description');
          description.id = `${caption.id}-description`;
          description.textContent = slot.def.description;
          row.append(description);
        }
        // The slot's note: its editor is missing or failed (then it can change: `read`), or its plugin is off.
        const note = this.#el('p', 'osf-note osf-slot-note');
        note.id = `${caption.id}-note`;
        row.append(note);
        const error = this.#el('p', 'osf-error');
        error.id = `${caption.id}-error`;
        error.hidden = true;
        row.append(error);
        this.#showSlotNote(row, slot);
        slot.editor.onChange(() => {
          const value = slot.read();
          this.#showSlotNote(row, slot);
          model.setField(slot.def.key, value);
        });
        return row;
      }),
    );
  }

  /** A field's note as its slot says now, and what describes its editor. */
  #showSlotNote(row: HTMLElement, slot: FieldSlot): void {
    const note = row.querySelector<HTMLParagraphElement>(':scope > .osf-slot-note');
    if (!note) return;
    note.hidden = slot.note === undefined;
    note.textContent = slot.note === undefined ? '' : this.#t(slot.note);
    this.#describe(row, slot.editor.element);
  }

  /** A field's editor is described by its description, note and error that show, and invalid while it has an error. */
  #describe(row: HTMLElement, editor: HTMLElement): void {
    const shown = [':scope > .osf-description', ':scope > .osf-slot-note', ':scope > .osf-error']
      .map((selector) => row.querySelector<HTMLElement>(selector))
      .filter((part): part is HTMLElement => part !== null && !part.hidden)
      .map((part) => part.id);
    if (shown.length) editor.setAttribute('aria-describedby', shown.join(' '));
    else editor.removeAttribute('aria-describedby');
    const error = row.querySelector<HTMLElement>(':scope > .osf-error');
    if (error && !error.hidden) editor.setAttribute('aria-invalid', 'true');
    else editor.removeAttribute('aria-invalid');
  }

  /** A translator that names whole days in `zone`, the one they're picked in; kept per zone. */
  #dayTranslator(zone: string): Translator {
    if (this.#days?.zone !== zone)
      this.#days = { zone, translator: createTranslator(this.#view.locale, { timeZone: zone }) };
    return this.#days.translator;
  }

  /** The translator for what a check or a save says of the type's times: days, as its pickers have them, or times. */
  #saying(): Translator {
    const days = daysOfType(this.#model.type?.granularity, this.#model.pickerZone);
    if (!days) return this.#translator;
    if (this.#inDays?.days.zone !== days.zone || this.#inDays.days.halves !== days.halves)
      this.#inDays = { days, translator: this.#view.inDays(days) };
    return this.#inDays.translator;
  }

  /**
   * What the last save, else the last check, said (spec §4.5): a custom field's refusal under that field, the rest
   * above the buttons.
   */
  #syncFeedback(): void {
    const model = this.#model;
    const problem = model.saveProblem;
    const context = { translator: this.#saying(), read: model.timeline, quotas: model.quotas };
    const failed = problem ? ({ ok: false, problem, reload: false } as const) : undefined;
    const granularity = model.type?.granularity;
    const days = granularity === 'day' || granularity === 'half_day';
    const lines = model.writesSeries
      ? seriesLines(failed ?? model.seriesCheck, {
          ...context,
          ...(days ? { dayTranslator: this.#dayTranslator(model.seriesZone) } : {}),
          // A change of schedule starts a new series, which makes its dates; any other change changes them.
          changes: model.isSeries && !model.scheduleNote,
        })
      : feedbackLines(failed ?? model.check, context);
    const byField = new Map<string, string[]>();
    const shown: HTMLParagraphElement[] = [];
    // A 403 while "Confirm now" is ticked says the user may not confirm: it shows under the checkbox.
    const checked = model.writesSeries ? model.seriesCheck : model.check;
    const refusal = problem ?? (checked && !checked.ok ? checked.problem : undefined);
    const confirmRefused = model.showConfirm && model.draft.confirm && refusal?.status === 403;
    const confirmTexts: string[] = [];
    for (const line of lines) {
      if (confirmRefused) {
        confirmTexts.push(line.text);
        continue;
      }
      if (line.field !== undefined && model.fieldDefs.some((def) => def.key === line.field)) {
        byField.set(line.field, [...(byField.get(line.field) ?? []), line.text]);
        continue;
      }
      const paragraph = this.#el(
        'p',
        line.tone === 'error' ? 'osf-error' : line.tone === 'warning' ? 'osf-warning' : 'osf-note',
      );
      paragraph.textContent = line.text;
      shown.push(paragraph);
    }
    this.#lines.replaceChildren(...shown);
    this.#confirmError.hidden = confirmTexts.length === 0;
    this.#confirmError.textContent = confirmTexts.join('\n');
    if (confirmRefused) this.#confirm.setAttribute('aria-invalid', 'true');
    else this.#confirm.removeAttribute('aria-invalid');
    for (const row of this.#fields.querySelectorAll<HTMLElement>('.osf-field')) {
      const error = row.querySelector<HTMLParagraphElement>(':scope > .osf-error');
      if (!error) continue;
      const texts = byField.get(row.dataset.key ?? '');
      error.hidden = !texts;
      error.textContent = texts?.join('\n') ?? '';
      const slot = this.#slots.find((candidate) => candidate.def.key === row.dataset.key);
      if (slot) this.#describe(row, slot.editor.element);
    }
    this.#backToApproval.hidden = !model.backToApproval;
    this.#overrideField.hidden = !model.canOverride;
    this.#override.checked = model.draft.overrideRules;
  }

  destroy(): void {
    this.#thumbs?.dispose();
    this.#images?.dispose();
    this.#repeat.destroy();
    for (const row of this.#rows) this.#destroyRow(row);
    this.#rows = [];
    for (const slot of this.#slots) slot.destroy();
    this.#slots = [];
  }
}
