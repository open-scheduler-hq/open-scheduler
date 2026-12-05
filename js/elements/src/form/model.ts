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
  type BookingWrite,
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
  localProblem,
  makerAllowed,
  networkProblem,
  newDraft,
  type PickerValue,
  type Problem,
  ProblemError,
  pickerZone,
  placed,
  privateKeys,
  problemFromResponse,
  type Quota,
  type RemoveResult,
  rebaseDraft,
  type StatusAction,
  type StatusResult,
  seesPrivate,
  storedDraft,
  switchType,
  type Timeline,
  type TimelineController,
  toPicker,
  type WorkspaceAction,
  type WriteOptions,
} from '@open-scheduler/core';
import { STATUS_ACTIONS, statusItems } from '../status';
import { type DryRunScheduler, scheduleDryRun } from './dryrun';
import { allOverridable } from './feedback';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** A button of the form besides Save and Close (spec §4.6). */
export type FormAction = StatusAction | 'delete';

/** A write's answer as stored: without the write's `warnings` and `usage`. */
function storedOf(write: BookingWrite): Booking {
  const { warnings: _warnings, usage: _usage, ...booking } = write;
  return booking;
}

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
  /** Show without editing or acting, whatever the user may do. */
  readonly readOnly?: boolean;
  readonly now?: () => Date;
  /** How long after the last change a check runs (spec §4.5); 400 ms. */
  readonly checkDelay?: number;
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
  /** The last check's answer for the draft as it is (spec §4.5); undefined until one answers after a change. */
  check: EditResult | undefined;
  /** Whether a check waits or runs. */
  checking = false;
  /** The workspace's quotas by id, read once, when a check's answer first uses one (spec §4.5). */
  quotas: ReadonlyMap<string, Quota> = new Map();
  /** Whether the user deleted the booking from the form. */
  deleted = false;
  /**
   * Goes up each time the draft is replaced rather than edited (a save, a status change, someone else's version), so
   * the controls that keep their own values, such as the custom fields' editors, take the new ones.
   */
  revision = 0;
  #quotasAsked = false;
  readonly #checks: DryRunScheduler;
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
    this.#checks = scheduleDryRun(
      (signal) => this.#send({ dryRun: true, signal }),
      (result) => this.#answered(result),
      options.checkDelay ?? 400,
    );
  }

  /** Stops a check that waits or runs, e.g. when the form goes away. */
  dispose(): void {
    this.#checks.cancel();
    this.checking = false;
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
      this.#recheck();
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
    if (this.#options.readOnly || this.deleted) return true;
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
    if (this.readOnly || this.type?.approval !== 'required' || !this.actions.includes('approve')) return false;
    return !this.stored || this.stored.status === 'requested' || this.backToApproval || this.draft.confirm;
  }

  /** The status the booking would get: the last check's, else what the type and the stored status suggest. */
  get #status(): Booking['status'] | undefined {
    if (this.check?.ok) return this.check.booking.status;
    if (this.stored) return this.stored.status;
    return this.type?.approval === 'required' && !this.draft.confirm ? 'requested' : 'confirmed';
  }

  /** The save button's text code (spec §4.5): "Send request" when the booking would wait for approval. */
  get saveLabel(): 'ui.form.save' | 'ui.form.request' {
    return this.#status === 'requested' ? 'ui.form.request' : 'ui.form.save';
  }

  /** Whether saving an edit sends a confirmed booking back for approval, as the last check says (spec §4.5). */
  get backToApproval(): boolean {
    return this.stored?.status === 'confirmed' && this.check?.ok === true && this.check.booking.status === 'requested';
  }

  /** The refusal the form shows: the last save's, else the last check's. */
  get refusal(): Problem | undefined {
    if (this.saveProblem) return this.saveProblem;
    return this.check && !this.check.ok ? this.check.problem : undefined;
  }

  /**
   * Whether "Save anyway" shows (spec §4.5): with `override`, for a refusal every item of which an override lifts,
   * and while it's ticked, so the user can untick it.
   */
  get canOverride(): boolean {
    if (this.readOnly || !this.actions.includes('override')) return false;
    return this.draft.overrideRules || allOverridable(this.refusal);
  }

  setOverride(on: boolean): void {
    this.#set({ ...this.draft, overrideRules: on });
  }

  /**
   * The buttons besides Save and Close (spec §4.6): Approve and Decline for a request the user may decide, Cancel
   * booking, Delete; none when the host shows the form read-only, nor for a booking that isn't active any more.
   */
  get statusActions(): readonly FormAction[] {
    const stored = this.stored;
    if (!stored || this.#options.readOnly || this.deleted || !this.#inRead) return [];
    const offered = statusItems(stored.status, this.allowed);
    const actions: FormAction[] = STATUS_ACTIONS.filter((action) => offered[action]);
    if (this.allowed.includes('delete')) actions.push('delete');
    return actions;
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
    this.#recheck();
    this.#changed();
  }

  /** Drops the last answer, and checks the draft again in a moment when it's complete and has changes (spec §4.5). */
  #recheck(): void {
    this.check = undefined;
    if (this.state === 'ready' && !this.readOnly && this.complete && this.changed) {
      this.checking = true;
      this.#checks.schedule();
    } else {
      this.checking = false;
      this.#checks.cancel();
    }
  }

  #answered(result: EditResult): void {
    this.check = result;
    this.checking = false;
    this.#changed();
    if (result.ok && result.booking.usage?.length && !this.#quotasAsked) void this.#readQuotas();
  }

  /** The workspace's quotas, for the usage lines' names and units; none when they can't be read. */
  async #readQuotas(): Promise<void> {
    this.#quotasAsked = true;
    const quotas = new Map<string, Quota>();
    let cursor: string | null | undefined;
    try {
      do {
        const query = { workspace_id: this.timeline.workspace.id, limit: 1000, ...(cursor ? { cursor } : {}) };
        const answer = await this.controller.client.GET('/v1/quotas', { params: { query } });
        if (!answer.data) return;
        for (const quota of answer.data.items) quotas.set(quota.id, quota);
        cursor = answer.data.next_cursor;
      } while (cursor);
    } catch {
      return;
    }
    this.quotas = quotas;
    this.#changed();
  }

  /** A create, or an edit's changes on the version the form shows. */
  #send(options: WriteOptions): Promise<EditResult> {
    const stored = this.stored;
    return stored
      ? this.controller.update(stored.id, this.patch(), { ...options, version: stored.version })
      : this.controller.create(this.input(), options);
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
    this.#checks.cancel();
    this.checking = false;
    const stored = this.stored;
    const sentFields = this.draft.fields;
    const sending = this.#send({});
    this.saving = true;
    this.#changed();
    const result = await sending;
    this.saving = false;
    if (result.ok) {
      this.#show(storedOf(result.booking));
      if (!stored) {
        this.#inRead = true;
        // As the controller records it: its maker sees its private fields, unless the answer hides what was sent.
        this.allowed = makerAllowed(this.type, seesPrivate(this.type, sentFields, result.booking.fields));
      }
    } else if (stored && result.problem.status === 412) {
      this.saveProblem = await this.#rebase(stored);
      this.#recheck();
    } else {
      this.saveProblem = result.problem;
    }
    this.#changed();
    return result.ok ? { ...result, created: !stored } : result;
  }

  /** The form shows `booking` as stored, with nothing to save. */
  #show(booking: Booking): void {
    this.stored = booking;
    this.#draft = storedDraft(booking);
    this.saveProblem = undefined;
    this.check = undefined;
    this.revision += 1;
  }

  /**
   * After a 412 (spec §4.4): loads the booking's new version and puts the user's changes on it, so the next save is
   * made on that version; answers the problem to show.
   */
  async #rebase(stored: Booking): Promise<Problem> {
    let theirs: Booking;
    try {
      theirs = await this.#fetch(stored.id);
    } catch (error) {
      return error instanceof ProblemError ? error.problem : networkProblem(error);
    }
    this.#draft = rebaseDraft(this.draft, storedDraft(stored), storedDraft(theirs));
    this.stored = theirs;
    this.revision += 1;
    return localProblem('ui.form.changed_elsewhere', 412);
  }

  /** Approves, declines or cancels the booking (spec §4.6), with the comment for its history. */
  async act(action: StatusAction, comment?: string): Promise<StatusResult> {
    const stored = this.#editing();
    this.#checks.cancel();
    this.checking = false;
    this.saving = true;
    this.#changed();
    const result = await this.controller[action](stored.id, comment, { version: stored.version });
    this.saving = false;
    if (result.ok) {
      this.#show(result.booking);
      if (!result.shown) this.#inRead = false; // declined or cancelled: only shown now
    } else {
      await this.#failed(stored, result.problem);
    }
    this.#changed();
    return result;
  }

  /** Deletes the booking (spec §4.6); the form then only shows it. */
  async remove(): Promise<RemoveResult> {
    const stored = this.#editing();
    this.#checks.cancel();
    this.checking = false;
    this.saving = true;
    this.#changed();
    const result = await this.controller.remove(stored.id, { version: stored.version });
    this.saving = false;
    if (result.ok) {
      this.deleted = true;
      this.check = undefined;
      this.saveProblem = undefined;
    } else {
      await this.#failed(stored, result.problem);
    }
    this.#changed();
    return result;
  }

  /** A status change or delete refused: on 412, the other version is loaded with the input on top, as for Save. */
  async #failed(stored: Booking, problem: Problem): Promise<void> {
    if (problem.status !== 412) {
      this.saveProblem = problem;
      return;
    }
    this.saveProblem = await this.#rebase(stored);
    this.#recheck();
  }

  #editing(): Booking {
    if (!this.stored) throw new Error('A new booking has no status to change.');
    return this.stored;
  }
}
