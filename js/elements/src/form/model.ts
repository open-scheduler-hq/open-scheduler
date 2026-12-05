/**
 * The booking form's model (M5 spec §4): what the form loads, the draft as the user edits it, and what it saves.
 * Headless, so its rules are tested without a browser; `<os-booking-form>` binds Bryntum's widgets to it.
 */
import {
  type Booking,
  type BookingAction,
  type BookingInput,
  type BookingPatch,
  type BookingType,
  browserZone,
  changedPatch,
  createInput,
  type Draft,
  defaultBookedFor,
  type Edge,
  type EditResult,
  type FieldDef,
  fromPicker,
  gridOf,
  isComplete,
  networkProblem,
  newDraft,
  type PickerValue,
  type Problem,
  ProblemError,
  pickerZone,
  placed,
  privateKeys,
  problemFromResponse,
  storedDraft,
  switchType,
  type Timeline,
  type TimelineController,
  toPicker,
  type WorkspaceAction,
} from '@open-scheduler/core';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** What a form starts from: the booking to edit, or what to fill a new one with (spec §4.1). */
export interface FormInit {
  readonly bookingId?: string;
  readonly bookingTypeId?: string;
  /** The resources, each with its amount; an amount left out takes the type's default. */
  readonly resources?: readonly { readonly resourceId: string; readonly amount?: number | null }[];
  readonly start?: Date;
  readonly end?: Date;
  readonly fields?: Readonly<Record<string, unknown>>;
  readonly description?: string | null;
  readonly bookedFor?: string | null;
}

export interface FormModelOptions {
  readonly controller: TimelineController;
  /** A view's read of the workspace (spec §6); without it the form reads one day itself. */
  readonly timeline?: Timeline | undefined;
  readonly init: FormInit;
  /** Show without editing, whatever the user may do. */
  readonly readOnly?: boolean;
  readonly now?: () => Date;
}

export type FormState = 'loading' | 'ready' | 'failed';

/** A choice of "For" (spec §4.3 item 4): a user id, or null for nobody; `code` is a text code, `label` a name. */
export type ForChoice =
  | { readonly value: string | null; readonly code: 'ui.form.me' | 'ui.form.nobody' }
  | { readonly value: string; readonly label: string };

/** A save's answer: `created` tells a new booking from an edit. */
export type SaveResult =
  | (Extract<EditResult, { ok: true }> & { created: boolean })
  | Extract<EditResult, { ok: false }>;

export class FormModel {
  readonly controller: TimelineController;
  state: FormState = 'loading';
  /** Why loading failed. */
  problem: Problem | undefined;
  /** Why the last save failed; cleared by the next change. */
  saveProblem: Problem | undefined;
  saving = false;
  /** The booking being edited, as stored; undefined for a new one. */
  stored: Booking | undefined;
  /** What the user may do with the stored booking (M3 spec §3.8). */
  allowed: readonly BookingAction[] = [];
  #read: Timeline | undefined;
  #draft: Draft | undefined;
  /** Whether the stored booking is in the read, so the controller knows its version. */
  #inRead = false;
  readonly #options: FormModelOptions;
  readonly #listeners = new Set<() => void>();
  readonly #now: () => Date;

  constructor(options: FormModelOptions) {
    this.controller = options.controller;
    this.#options = options;
    this.#now = options.now ?? (() => new Date());
  }

  /** Calls `listener` after every change; answers a function that stops it. */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #changed(): void {
    for (const listener of [...this.#listeners]) listener();
  }

  /**
   * Loads what the form needs (spec §4.2): the booking to edit, then, without a view's read, the timeline for one day:
   * the booking's, or the new booking's start's, or today.
   */
  async load(): Promise<void> {
    const { init } = this.#options;
    try {
      let read = this.#options.timeline;
      let fetched: Booking | undefined;
      if (init.bookingId !== undefined && !read?.bookings.some((booking) => booking.id === init.bookingId)) {
        fetched = await this.#fetch(init.bookingId);
      }
      if (!read) {
        const day = fetched ? new Date(fetched.start) : (init.start ?? this.#now());
        const shown = this.controller.toDisplay(day);
        const from = new Date(shown.getFullYear(), shown.getMonth(), shown.getDate());
        await this.controller.load(from, new Date(from.getTime() + DAY_MS));
        read = this.controller.timeline;
      }
      if (!read) throw new ProblemError(networkProblem(new Error('no timeline')));
      this.#read = read;
      const inRead = read.bookings.find((booking) => booking.id === init.bookingId);
      this.#inRead = inRead !== undefined;
      this.stored = inRead ?? fetched;
      this.allowed = inRead ? (read.allowed[inRead.id] ?? []) : [];
      this.#draft = this.stored ? storedDraft(this.stored) : this.#fresh(read);
      this.state = 'ready';
    } catch (error) {
      this.problem = error instanceof ProblemError ? error.problem : networkProblem(error);
      this.state = 'failed';
    }
    this.#changed();
  }

  async #fetch(id: string): Promise<Booking> {
    let answer: { data?: Booking; error?: unknown; response: Response };
    try {
      answer = await this.controller.client.GET('/v1/bookings/{booking_id}', { params: { path: { booking_id: id } } });
    } catch (error) {
      throw new ProblemError(networkProblem(error));
    }
    if (!answer.data) throw new ProblemError(problemFromResponse(answer.response, answer.error));
    return answer.data;
  }

  /** A new booking: the attributes' values, its times on the type's grid (an hour from now when none are given). */
  #fresh(read: Timeline): Draft {
    const { init } = this.#options;
    const start = init.start ?? this.#now();
    const end = init.end ?? new Date(start.getTime() + HOUR_MS);
    const draft = newDraft(read.booking_types, {
      ...(init.bookingTypeId === undefined ? {} : { bookingTypeId: init.bookingTypeId }),
      resources: init.resources ?? [],
      start,
      end,
      ...(init.bookedFor === undefined ? {} : { bookedFor: init.bookedFor }),
      ...(init.fields === undefined ? {} : { fields: init.fields }),
      ...(init.description === undefined ? {} : { description: init.description }),
    });
    const type = read.booking_types.find((t) => t.id === draft.bookingTypeId);
    if (!type) return draft;
    return { ...draft, ...placed(start, end, { start: true, end: true }, gridOf(type), read.workspace.time_zone) };
  }

  get #loaded(): { read: Timeline; draft: Draft } {
    if (!this.#read || !this.#draft) throw new Error('The form has not loaded.');
    return { read: this.#read, draft: this.#draft };
  }

  /** The workspace's read; throws before the form has loaded. */
  get timeline(): Timeline {
    return this.#loaded.read;
  }

  get draft(): Draft {
    return this.#loaded.draft;
  }

  /** The workspace's booking types, in the read's order. */
  get types(): readonly BookingType[] {
    return this.#read?.booking_types ?? [];
  }

  /** The draft's type. */
  get type(): BookingType | undefined {
    return this.types.find((type) => type.id === this.#draft?.bookingTypeId);
  }

  /** What the user may do in the workspace (M3 spec §3.8, M5 spec §3.2). */
  get actions(): readonly WorkspaceAction[] {
    return this.#read?.actions ?? [];
  }

  /**
   * Whether the form only shows: when asked, without `book` for a new booking, without `update` for an edit, and for
   * a booking the read leaves out (declined, cancelled).
   */
  get readOnly(): boolean {
    if (this.#options.readOnly) return true;
    if (!this.stored) return !this.actions.includes('book');
    return !this.#inRead || !this.allowed.includes('update');
  }

  /** The private field keys the user can't see: an existing booking's, without `view_private` (spec §4.3 item 6). */
  get hidden(): ReadonlySet<string> {
    if (!this.stored || this.allowed.includes('view_private')) return new Set();
    return new Set(privateKeys(this.type));
  }

  get #workspaceZone(): string {
    return this.#loaded.read.workspace.time_zone;
  }

  /** The zone the pickers show: the workspace's for days and half days, else the display zone (spec §4.3 item 3). */
  get pickerZone(): string {
    const display = this.controller.zone ?? this.#workspaceZone;
    return pickerZone(this.type?.granularity ?? 'any', display, this.#workspaceZone);
  }

  /** The zone to name under the times: the pickers' when it isn't the browser's, whose clock the user may assume. */
  get zoneNote(): string | undefined {
    const zone = this.pickerZone;
    return zone === browserZone() ? undefined : zone;
  }

  /** What a picker shows for the draft's start or end. */
  picker(edge: Edge): PickerValue {
    const draft = this.draft;
    return toPicker(edge === 'start' ? draft.start : draft.end, edge, this.type?.granularity ?? 'any', this.pickerZone);
  }

  /** A picked start or end: it goes to the type's grid; an end it passes moves one step after it. */
  setPicker(edge: Edge, value: PickerValue): void {
    const draft = this.draft;
    const type = this.type;
    const instant = fromPicker(value, edge, type?.granularity ?? 'any', this.pickerZone);
    const start = edge === 'start' ? instant : draft.start;
    const end = edge === 'end' ? instant : draft.end;
    const moved = { start: edge === 'start', end: edge === 'end' };
    const times = type ? placed(start, end, moved, gridOf(type), this.#workspaceZone) : { start, end };
    this.#set({ ...draft, ...times });
  }

  setType(id: string): void {
    const to = this.types.find((type) => type.id === id);
    if (!to || to.id === this.draft.bookingTypeId) return;
    this.#set(switchType(this.draft, to, this.#workspaceZone));
  }

  /** The resources picked, in order: those kept keep their amounts, new ones get the type's default. */
  setResources(ids: readonly string[]): void {
    const amounts = new Map(this.draft.resources.map((r) => [r.resourceId, r.amount]));
    const fallback = this.type?.default_amount ?? null;
    const resources = [...new Set(ids)].map((resourceId) => ({
      resourceId,
      amount: amounts.has(resourceId) ? (amounts.get(resourceId) ?? null) : fallback,
    }));
    this.#set({ ...this.draft, resources });
  }

  /** A resource's amount: a number in its type's unit, or null for its full capacity. */
  setAmount(resourceId: string, amount: number | null): void {
    const resources = this.draft.resources.map((r) => (r.resourceId === resourceId ? { ...r, amount } : r));
    this.#set({ ...this.draft, resources });
  }

  setDescription(text: string | null): void {
    this.#set({ ...this.draft, description: text });
  }

  /** A custom field's value; an empty one (null, empty text) is left out when saving. */
  setField(key: string, value: unknown): void {
    this.#set({ ...this.draft, fields: { ...this.draft.fields, [key]: value } });
  }

  /** "For", picked by the user: from now on it no longer follows the resources. */
  setBookedFor(user: string | null): void {
    this.#set({ ...this.draft, bookedFor: user });
  }

  /** "Confirm now". */
  setConfirm(confirm: boolean): void {
    this.#set({ ...this.draft, confirm });
  }

  /** The type's fields the user sees, in its order (spec §4.3 item 6). */
  get fieldDefs(): readonly FieldDef[] {
    const hidden = this.hidden;
    return (this.type?.field_defs ?? []).filter((field) => !hidden.has(field.key));
  }

  /** Whether "For" shows: with `book_others` (spec §4.3 item 4). */
  get showFor(): boolean {
    return this.actions.includes('book_others');
  }

  /** Whom the booking is for, as the form shows it: the user's pick, the stored value, or the server's default. */
  get bookedFor(): string | null {
    const draft = this.draft;
    if (draft.bookedFor !== undefined) return draft.bookedFor;
    if (this.stored) return this.stored.booked_for;
    const users = new Map(this.timeline.resources.map((resource) => [resource.id, resource.user_id]));
    return defaultBookedFor(draft.resources, (id) => users.get(id), this.timeline.user.id);
  }

  /**
   * "Me", the workspace's resources that are users (by their names), and "Nobody"; a stored value that isn't among
   * them stays, shown by its id.
   */
  get forChoices(): readonly ForChoice[] {
    const me = this.timeline.user.id;
    const people = new Map<string, string>();
    for (const resource of this.timeline.resources) {
      if (resource.user_id && resource.user_id !== me && !people.has(resource.user_id)) {
        people.set(resource.user_id, resource.name);
      }
    }
    const choices: ForChoice[] = [
      { value: me, code: 'ui.form.me' },
      ...[...people].map(([value, label]) => ({ value, label })),
      { value: null, code: 'ui.form.nobody' },
    ];
    const current = this.bookedFor;
    if (current !== null && !choices.some((choice) => choice.value === current)) {
      choices.push({ value: current, label: current });
    }
    return choices;
  }

  /**
   * Whether "Confirm now" shows: for a type that needs approval, to a user who may approve, on a new booking or one
   * that waits (spec §4.3 item 5).
   */
  get showConfirm(): boolean {
    if (this.type?.approval !== 'required' || !this.actions.includes('approve')) return false;
    return !this.stored || this.stored.status === 'requested';
  }

  /** The body a new booking sends. */
  input(): BookingInput {
    return createInput(this.draft, this.hidden);
  }

  /** The body an edit sends: what changed. */
  patch(): BookingPatch {
    if (!this.stored) throw new Error('A new booking has no patch.');
    return changedPatch(this.draft, this.stored, this.hidden);
  }

  #set(draft: Draft): void {
    this.#draft = draft;
    this.saveProblem = undefined;
    this.#changed();
  }

  /** Whether the draft can be saved: a type, a resource, times in order, the required fields (spec §4.5). */
  get complete(): boolean {
    return isComplete(this.draft, this.type, this.hidden);
  }

  /** Whether there's anything to save: always for a new booking; for an edit, a change. */
  get changed(): boolean {
    return !this.stored || Object.keys(this.patch()).length > 0;
  }

  /** Creates the booking, or sends an edit's changes (spec §4.4). */
  async save(): Promise<SaveResult> {
    const stored = this.stored;
    const sending = stored ? this.controller.update(stored.id, this.patch()) : this.controller.create(this.input());
    this.saving = true;
    this.#changed();
    const result = await sending;
    this.saving = false;
    this.saveProblem = result.ok ? undefined : result.problem;
    this.#changed();
    return result.ok ? { ...result, created: !stored } : result;
  }
}
