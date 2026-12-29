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
  changesSchedule,
  createInput,
  type Draft,
  defaultBookedFor,
  type Edge,
  type EditResult,
  type FieldDef,
  followStart,
  fromPicker,
  gridOf,
  type HandoverAction,
  handoverOffered,
  isComplete,
  isGuest,
  localProblem,
  makerAllowed,
  networkProblem,
  newDraft,
  type OnConflict,
  openTypes,
  type PickerValue,
  type Problem,
  ProblemError,
  pickerZone,
  placed,
  privateKeys,
  problemFromResponse,
  type Quota,
  type RemoveResult,
  type Repeat,
  rebaseDraft,
  repeatOf,
  repeatProblem,
  type Series,
  type SeriesAction,
  type SeriesInput,
  type SeriesPatch,
  type SeriesResult,
  type SeriesWrite,
  type StatusAction,
  type StatusResult,
  sameRepeat,
  seesPrivate,
  seriesInput,
  seriesPatch,
  storedDraft,
  storedSeriesDraft,
  switchType,
  type Timeline,
  type TimelineController,
  toPicker,
  type WaitingFor,
  type WorkspaceAction,
  type WriteOptions,
  waitingFor,
} from '@open-scheduler/core';
import { HANDOVER_ACTIONS, STATUS_ACTIONS, statusItems } from '../status';
import { type DryRunScheduler, scheduleDryRun } from './dryrun';
import { allOverridable } from './feedback';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** A check's answer: for the booking, or for the series a new booking that repeats would make (spec §7.2). */
type Checked =
  { readonly series: false; readonly result: EditResult } | { readonly series: true; readonly result: SeriesResult };

/** A series as stored: without a write's `bookings` and `skipped`. */
function plainSeries(series: Series | SeriesWrite): Series {
  const { allowed: _allowed, ...rest } = series;
  if (!('bookings' in rest)) return rest;
  const { bookings: _bookings, skipped: _skipped, ...plain } = rest;
  return plain;
}

/** A button of the form besides Save and Close (spec §4.6). */
export type FormAction = StatusAction | HandoverAction | 'delete';
/** A series' button (spec §7.3). */
export type FormSeriesAction = StatusAction | 'delete';

/** Whether a type has rules about who may book: `allowed_users`, and a plugin's, whose kind may say so (M10 §3.8). */
function refusesUsers(type: BookingType): boolean {
  return type.rules.some((rule) => rule.kind === 'allowed_users' || rule.kind === 'plugin');
}

/** A write's answer as stored: without the write's `warnings` and `usage`. */
function storedOf(write: BookingWrite): Booking {
  const { warnings: _warnings, usage: _usage, ...booking } = write;
  return booking;
}

/** What a form starts from: the booking to edit, or what to fill a new one with (spec §4.1). */
export interface FormInit {
  readonly bookingId?: string;
  /** A series to edit (spec §7.3); it wins over `bookingId`. */
  readonly seriesId?: string;
  readonly bookingTypeId?: string;
  /** The resources, each with its amount; an amount left out takes the type's default. */
  readonly resources?: readonly { readonly resourceId: string; readonly amount?: number | null }[];
  readonly start?: Date;
  readonly end?: Date;
  readonly fields?: Readonly<Record<string, unknown>>;
  readonly description?: string | null;
  readonly bookedFor?: string | null;
  /** A new booking's repeat, as an RFC 5545 rule in the workspace's zone (M9 spec §4.5). */
  readonly rule?: string;
  /** A new booking's tentative mark, kept for a type that takes tentative bookings. */
  readonly tentative?: boolean;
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
  | { readonly value: string | null; readonly code: 'ui.form.me' | 'ui.form.nobody' | 'ui.visitor' }
  | { readonly value: string; readonly label: string };

/** A save's answer: `created` tells a new booking from an edit. */
export type SaveResult =
  | (Extract<EditResult, { ok: true }> & { created: boolean })
  | { ok: true; series: SeriesWrite; created: boolean }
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
  /** The last check's answer for the series (spec §7.2): a new booking that repeats, or a series' changes. */
  seriesCheck: SeriesResult | undefined;
  /** The repeat choice (spec §7.2): none for a booking. */
  repeat: Repeat = { kind: 'none' };
  /** What a series write does about dates that are refused: `fail` saves nothing, `skip` leaves them out. */
  onConflict: OnConflict = 'fail';
  /** The series the form edits (spec §7.3), as stored; undefined for a booking. */
  storedSeries: Series | undefined;
  /** The stored series' rule as a choice: a rule is sent only when the choice gives another. */
  #storedRepeat: Repeat = { kind: 'none' };
  /** Whether the user sees the series' private fields: an occurrence in the read says so, or they made it here. */
  #seriesSeesPrivate = false;
  /** What the user may do with the series the form shows, as the series read said (spec §7.1). */
  #seriesRights: { readonly id: string; readonly allowed: readonly SeriesAction[] } | undefined;
  /** Whether a check waits or runs. */
  checking = false;
  /** The workspace's quotas by id, read once, when a check's answer first uses one (spec §4.5). */
  quotas: ReadonlyMap<string, Quota> = new Map();
  /**
   * The tree's resources the chosen type's `allowed_users` rules refuse the booking's user, each with whether the rule
   * rejects (else it warns) (M8 spec §2.5); empty without such a rule, or when they can't be read.
   */
  refused: ReadonlyMap<string, boolean> = new Map();
  #refusedKey = '';
  /** Whether the user deleted the booking from the form. */
  deleted = false;
  /**
   * Goes up each time the draft is replaced rather than edited (a save, a status change, someone else's version), so
   * the controls that keep their own values, such as the custom fields' editors, take the new ones.
   */
  revision = 0;
  /** What a new booking held when the form had loaded. */
  #start = '';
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
      (signal) => this.#checkNow(signal),
      (checked) => this.#answered(checked),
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
    this.#readRefused();
    for (const listener of [...this.#listeners]) listener();
  }

  /** Reads the refused resources when the type or the user changed; a later read wins over an earlier one. */
  #readRefused(): void {
    if (this.state !== 'ready' || this.#draft === undefined) return;
    const type = this.type;
    const user = this.#checkedUser;
    const key = type && refusesUsers(type) ? `${type.id}|${user}` : '';
    if (key === this.#refusedKey) return;
    this.#refusedKey = key;
    const had = this.refused.size > 0;
    this.refused = new Map();
    if (key === '' || !type) {
      if (had) queueMicrotask(() => this.#changed());
      return;
    }
    void this.#refusedBy(type.id, user).then((refused) => {
      if (key !== this.#refusedKey || !refused) return; // a failed read marks nothing
      this.refused = refused;
      this.#changed();
    });
  }

  /** Whom the type's user rules are asked about: whom the booking is for, else the user. */
  get #checkedUser(): string {
    return this.bookedFor ?? this.timeline.user.id;
  }

  /** The tree's resources the type's rules refuse `user`, as `refused` keeps them; undefined when the read fails. */
  async #refusedBy(typeId: string, user: string): Promise<Map<string, boolean> | undefined> {
    const params = {
      path: { workspace_id: this.timeline.workspace.id },
      query: { booking_type_id: typeId, user },
    };
    const answer = await this.controller.client
      .GET('/v1/workspaces/{workspace_id}/allowed-resources', { params })
      .catch(() => undefined);
    if (!answer?.data) return undefined;
    // One entry per rule: a resource any rule rejects is refused, whichever comes last.
    const refused = new Map<string, boolean>();
    for (const r of answer.data.refused) refused.set(r.resource_id, r.reject || refused.get(r.resource_id) === true);
    return refused;
  }

  /**
   * A new booking whose type the host didn't name starts with the first type its user can book its resources with: one
   * that takes them and whose rules refuse none of them (without resources: not every one it takes). The first type of
   * all may be one only a few may book, and the form then opened on a refusal though the next would do. With no such
   * type the draft keeps the first.
   */
  async #startType(read: Timeline): Promise<void> {
    const open = openTypes(read.booking_types);
    if (open.some((type) => type.id === this.#options.init.bookingTypeId)) return;
    const wanted = new Set(this.draft.resources.map((allocation) => allocation.resourceId));
    const inTree = new Set(read.nodes.map((node) => node.resource_id));
    const user = this.#checkedUser;
    for (const type of open) {
      const kinds = type.resource_type_ids ?? [];
      const takes = read.resources.filter(
        (resource) => inTree.has(resource.id) && (kinds.length === 0 || kinds.includes(resource.resource_type_id)),
      );
      const picked = wanted.size === 0 ? takes : takes.filter((resource) => wanted.has(resource.id));
      if (picked.length < wanted.size) continue;
      const refused = refusesUsers(type) ? await this.#refusedBy(type.id, user) : undefined;
      const free = picked.filter((resource) => refused?.get(resource.id) !== true);
      const fits = !refused || free.length >= (wanted.size || 1);
      if (fits && type.id !== this.draft.bookingTypeId) this.#draft = this.#fresh(read, type.id);
      if (type.id === this.draft.bookingTypeId) {
        // Asked already, also when the draft stays with it because no other fits.
        this.refused = refused ?? new Map();
        this.#refusedKey = refused ? `${type.id}|${user}` : '';
      }
      if (fits) return;
    }
  }

  /**
   * Loads what the form needs (spec §4.2): the booking to edit, then, without a view's read, the timeline for one day:
   * the booking's, or the new booking's start's, or today.
   */
  async load(): Promise<void> {
    const { init } = this.#options;
    try {
      if (init.seriesId !== undefined) {
        await this.#loadSeries(init.seriesId);
        this.state = 'ready';
        this.#recheck();
        this.#changed();
        return;
      }
      let read = this.#options.timeline;
      let fetched: Booking | undefined;
      if (init.bookingId !== undefined && !read?.bookings.some((booking) => booking.id === init.bookingId)) {
        fetched = await this.#fetch(init.bookingId);
      }
      read ??= await this.#readDay(fetched ? new Date(fetched.start) : (init.start ?? this.#now()));
      this.#read = read;
      const inRead = read.bookings.find((booking) => booking.id === init.bookingId);
      this.#inRead = inRead !== undefined;
      this.stored = inRead ?? fetched;
      this.allowed = inRead ? (read.allowed[inRead.id] ?? []) : [];
      this.#draft = this.stored ? storedDraft(this.stored) : this.#fresh(read);
      if (!this.stored) await this.#startType(read);
      // A new booking's repeat from its draft, once the draft's start is placed (M9 spec §4.5).
      if (!this.stored && init.rule) this.repeat = repeatOf(init.rule, this.#draft.start, read.workspace.time_zone);
      this.#start = this.#entered();
      this.state = 'ready';
      this.#recheck();
    } catch (error) {
      this.problem = error instanceof ProblemError ? error.problem : networkProblem(error);
      this.state = 'failed';
    }
    this.#changed();
  }

  /** The timeline for the day of `day`, read by the controller (spec §4.2). */
  async #readDay(day: Date): Promise<Timeline> {
    const shown = this.controller.toDisplay(day);
    const from = new Date(shown.getFullYear(), shown.getMonth(), shown.getDate());
    await this.controller.load(from, new Date(from.getTime() + DAY_MS));
    const read = this.controller.timeline;
    if (!read) throw new ProblemError(networkProblem(new Error('no timeline')));
    return read;
  }

  /**
   * Loads a series to edit (spec §7.3), and the timeline for its first day when there's none. The series read says
   * what the user may do with it and whether they see its private fields; a server that doesn't say leaves both to
   * the view's read: the series' rights there, and `view_private` on one of its occurrences.
   */
  async #loadSeries(id: string): Promise<void> {
    const answer = await this.controller.getSeries(id);
    if (!answer.ok) throw new ProblemError(answer.problem);
    const read = this.#read ?? this.#options.timeline ?? (await this.#readDay(new Date(answer.series.start)));
    this.#read = read;
    const rights = answer.series.allowed;
    if (rights) {
      this.#seriesRights = { id, allowed: rights.filter((right): right is SeriesAction => right !== 'view_private') };
      this.#seriesSeesPrivate = rights.includes('view_private');
    } else {
      const occurrence = read.bookings.find((booking) => booking.series_id === id);
      this.#seriesRights = undefined;
      this.#seriesSeesPrivate =
        occurrence !== undefined && (read.allowed[occurrence.id] ?? []).includes('view_private');
    }
    this.stored = undefined;
    this.allowed = [];
    this.#inRead = false;
    this.#showSeries(answer.series);
  }

  /**
   * "Edit the series" on an occurrence (spec §7.3): the form loads its series instead. When it can't (the series is
   * gone, the user may not see it, the network failed), the occurrence stays, as it was, and the form says why.
   */
  async editSeries(): Promise<void> {
    const id = this.occurrenceOf;
    if (id === undefined) return;
    this.#checks.cancel();
    this.checking = false;
    this.state = 'loading';
    this.#changed();
    try {
      await this.#loadSeries(id);
      this.state = 'ready';
      this.#recheck();
    } catch (error) {
      this.state = 'ready';
      this.saveProblem = error instanceof ProblemError ? error.problem : networkProblem(error);
    }
    this.#changed();
  }

  /** The form shows `series` as stored, with nothing to save. */
  #showSeries(series: Series | SeriesWrite): void {
    const plain = plainSeries(series);
    // A change of schedule answers a new series: the user may do with it what they could with the old one.
    const rights = this.#seriesRights;
    if (rights && this.storedSeries?.id === rights.id && plain.id !== rights.id) {
      this.#seriesRights = { id: plain.id, allowed: rights.allowed };
    }
    this.storedSeries = plain;
    this.#draft = storedSeriesDraft(plain);
    this.repeat = repeatOf(plain.rule, new Date(plain.start), plain.time_zone);
    this.#storedRepeat = this.repeat;
    this.saveProblem = undefined;
    this.check = undefined;
    this.seriesCheck = undefined;
    this.deleted = false;
    this.revision += 1;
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

  /**
   * A new booking: the attributes' values, its times on the type's grid (an hour from now when none are given, from the
   * minute: the pickers show no seconds, and a type with any times has no grid to round them off).
   */
  #fresh(read: Timeline, typeId: string | undefined = this.#options.init.bookingTypeId): Draft {
    const { init } = this.#options;
    const start = init.start ?? new Date(Math.floor(this.#now().getTime() / 60_000) * 60_000);
    const end = init.end ?? new Date(start.getTime() + HOUR_MS);
    const draft = newDraft(read.booking_types, {
      ...(typeId === undefined ? {} : { bookingTypeId: typeId }),
      resources: init.resources ?? [],
      start,
      end,
      ...(init.bookedFor === undefined ? {} : { bookedFor: init.bookedFor }),
      ...(init.fields === undefined ? {} : { fields: init.fields }),
      ...(init.description === undefined ? {} : { description: init.description }),
    });
    const type = read.booking_types.find((t) => t.id === draft.bookingTypeId);
    if (!type) return draft;
    const tentative = init.tentative === true && type.tentative === true;
    return {
      ...draft,
      tentative,
      ...placed(start, end, { start: true, end: true }, gridOf(type), read.workspace.time_zone),
    };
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

  /**
   * The types the picker offers (M8 spec §7.3, M10 spec §3.6): those open to new bookings, never a kind's prototype,
   * and the stored booking's (or series') own type even when it's archived, so an edit keeps it.
   */
  get pickableTypes(): readonly BookingType[] {
    const own = this.stored?.booking_type_id ?? this.storedSeries?.booking_type_id;
    return this.types.filter((type) => type.prototype !== true && (type.archived !== true || type.id === own));
  }

  /** A new booking with no type open to new bookings: the form says so instead of its fields (decision 11a). */
  get noOpenType(): boolean {
    return !this.stored && !this.storedSeries && this.pickableTypes.length === 0;
  }

  /**
   * What the form says instead of its fields when `noOpenType`: the workspace has no type yet, or none of its types
   * takes new bookings (each is archived or a kind's prototype).
   */
  get emptyNote(): 'ui.form.no_types' | 'ui.form.noOpenType' | undefined {
    if (!this.noOpenType) return undefined;
    return this.types.length === 0 ? 'ui.form.no_types' : 'ui.form.noOpenType';
  }

  /**
   * The stage the stored request (or series) waits at, as its stored type names its stages (M8 spec §3.5); null for
   * anything else, and for a new booking.
   */
  get waiting(): WaitingFor | null {
    const stored = this.storedSeries ?? this.stored;
    if (!stored) return null;
    return waitingFor(
      stored,
      this.types.find((type) => type.id === stored.booking_type_id),
    );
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
    if (this.storedSeries) return !this.#seriesAllowed(this.storedSeries.id).includes('update');
    if (!this.stored) return !this.actions.includes('book');
    return !this.#inRead || !this.allowed.includes('update');
  }

  /** The note that the user can't change the stored booking or series the form shows, greyed out: none once deleted. */
  get readOnlyNote(): 'ui.form.read_only' | 'ui.form.series_read_only' | undefined {
    if (!this.readOnly || this.deleted) return undefined;
    if (this.isSeries) return 'ui.form.series_read_only';
    return this.stored ? 'ui.form.read_only' : undefined;
  }

  /**
   * The private field keys the user can't see: an existing booking's, without `view_private` (spec §4.3 item 6). A
   * booking the read leaves out (declined, cancelled) came from the server without the values the user may not see:
   * those it has, the user sees; one it lacks stays hidden, as it may be one left out.
   */
  get hidden(): ReadonlySet<string> {
    if (this.storedSeries) return new Set(this.#seriesSeesPrivate ? [] : privateKeys(this.type));
    const stored = this.stored;
    if (!stored || this.allowed.includes('view_private')) return new Set();
    const keys = privateKeys(this.type);
    return new Set(this.#inRead ? keys : keys.filter((key) => !Object.hasOwn(stored.fields, key)));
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

  /**
   * A picked start or end: it goes to the type's grid; an end it passes moves one step after it. A repeat on the
   * start's weekday or day of the month moves with the start (`followStart`), unless the series is stored.
   */
  setPicker(edge: Edge, value: PickerValue): void {
    const draft = this.draft;
    const type = this.type;
    const instant = fromPicker(value, edge, type?.granularity ?? 'any', this.pickerZone);
    const start = edge === 'start' ? instant : draft.start;
    const end = edge === 'end' ? instant : draft.end;
    const moved = { start: edge === 'start', end: edge === 'end' };
    const times = type ? placed(start, end, moved, gridOf(type), this.#workspaceZone) : { start, end };
    // A new repeat follows the start; a stored series' rule is its own, changed only when the user changes it.
    if (this.showRepeat && !this.storedSeries) {
      this.repeat = followStart(this.repeat, draft.start, times.start, this.seriesZone);
    }
    this.#set({ ...draft, ...times });
  }

  setType(id: string): void {
    if (this.storedSeries) return; // a series keeps its type (spec §7.3)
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

  /** "Tentative" (M8 spec §7.1). */
  setTentative(tentative: boolean): void {
    this.#set({ ...this.draft, tentative });
  }

  /**
   * Whether "Tentative" shows: for a type that takes tentative bookings, or while the draft is tentative, so a booking
   * whose type was switched off can still be made firm.
   */
  get showTentative(): boolean {
    return this.type?.tentative === true || this.draft.tentative;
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

  /**
   * Whom the booking (or series) is for, as the form shows it: the user's pick, the stored value, or the server's
   * default.
   */
  get bookedFor(): string | null {
    const draft = this.draft;
    if (draft.bookedFor !== undefined) return draft.bookedFor;
    if (this.storedSeries) return this.storedSeries.booked_for;
    if (this.stored) return this.stored.booked_for;
    const { resources, resource_types, user } = this.timeline;
    const rows = new Map(resources.map((resource) => [resource.id, resource]));
    const people = new Set(resource_types.filter((type) => type.people).map((type) => type.id));
    const isUnlinked = (id: string) => {
      const row = rows.get(id);
      return row !== undefined && !row.user_id && people.has(row.resource_type_id);
    };
    return defaultBookedFor(draft.resources, (id) => rows.get(id)?.user_id, user.id, isUnlinked);
  }

  /**
   * "Me", the workspace's resources that are users (by their names), and "Nobody"; a stored value that isn't among
   * them stays, by the name the timeline read has for that user, else by its id.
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
      const user = this.timeline.users.find((known) => known.id === current);
      if (isGuest(current)) choices.push({ value: current, code: 'ui.visitor' });
      else choices.push({ value: current, label: user?.display_name || current });
    }
    return choices;
  }

  /**
   * Whether "Confirm now" shows: for a type that needs approval, to a user who may approve, on a new booking or one
   * that waits (spec §4.3 item 5).
   */
  get showConfirm(): boolean {
    if (this.storedSeries) return false; // a series' patch has no status: Approve confirms it
    if (this.readOnly || this.type?.approval !== 'required' || !this.actions.includes('approve')) return false;
    return !this.stored || this.stored.status === 'requested' || this.backToApproval || this.draft.confirm;
  }

  /**
   * The status the booking would get: the last check's, else what the type and the stored status suggest. A stored
   * series' changes make a request only when its check says a date would wait for approval.
   */
  get #status(): Booking['status'] | undefined {
    if (this.storedSeries) {
      const checked = this.seriesCheck;
      return checked?.ok && checked.series.bookings.some((booking) => booking.status === 'requested')
        ? 'requested'
        : 'confirmed';
    }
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

  /** The refusal the form shows: the last save's, else the last check's (the series' when it writes one). */
  get refusal(): Problem | undefined {
    if (this.saveProblem) return this.saveProblem;
    const checked = this.writesSeries ? this.seriesCheck : this.check;
    return checked && !checked.ok ? checked.problem : undefined;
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
    const now = this.#now();
    actions.push(
      ...HANDOVER_ACTIONS.filter(
        (action) => this.allowed.includes(action) && handoverOffered(action, stored.start, now),
      ),
    );
    if (this.allowed.includes('delete')) actions.push('delete');
    return actions;
  }

  /** Whether a return can end the booking early: Return is offered and the end is ahead. */
  get releasable(): boolean {
    const stored = this.stored;
    return (
      stored !== undefined && this.statusActions.includes('return') && Date.parse(stored.end) > this.#now().getTime()
    );
  }

  /** Whether the form edits a series (spec §7.3). */
  get isSeries(): boolean {
    return this.storedSeries !== undefined;
  }

  /** The series of the occurrence the form shows (spec §7.3); undefined for anything else. */
  get occurrenceOf(): string | undefined {
    return this.storedSeries ? undefined : (this.stored?.series_id ?? undefined);
  }

  /** Whether the Repeat section shows: for a new booking and for a series (spec §7.2). */
  get showRepeat(): boolean {
    return this.isSeries || !this.stored;
  }

  /** Whether the form writes a series: a series, or a new booking that repeats. */
  get writesSeries(): boolean {
    return this.isSeries || (!this.stored && this.repeat.kind !== 'none');
  }

  /** The zone the rule's days are in: the series', or the workspace's for a new one (the server's default). */
  get seriesZone(): string {
    return this.storedSeries?.time_zone ?? this.#workspaceZone;
  }

  /** What's wrong with the repeat choice before the server is asked, as a message code. */
  get repeatProblem(): string | undefined {
    return this.showRepeat ? repeatProblem(this.repeat, this.draft.start, this.seriesZone) : undefined;
  }

  /** Whether saving changes the series' schedule, which ends it and starts a new one (spec §7.3). */
  /**
   * Whether the series the form shows has begun, for a user who may change it: its times show its first date, so a
   * change of them needs a start in the future (`series.start_in_past`).
   */
  get seriesBegun(): boolean {
    const series = this.storedSeries;
    return series !== undefined && !this.readOnly && new Date(series.start) <= this.#now();
  }

  get scheduleNote(): boolean {
    return this.isSeries && this.repeatProblem === undefined && changesSchedule(this.seriesChanges());
  }

  /**
   * The series' buttons (spec §7.3), as `series_allowed` allows them; Decline goes with Approve, and both only while a
   * date waits for approval (its `approval_stage`, null when none does; a server that doesn't say leaves them).
   */
  get seriesActions(): readonly FormSeriesAction[] {
    const series = this.storedSeries;
    if (!series || this.#options.readOnly || this.deleted) return [];
    const allowed = this.#seriesAllowed(series.id);
    const waits = series.approval_stage !== null;
    const actions: FormSeriesAction[] = [...(waits ? (['approve', 'decline'] as const) : []), 'cancel', 'delete'];
    return actions.filter((action) => allowed.includes(action === 'decline' ? 'approve' : action));
  }

  /**
   * What the user may do with a series: what its read said, for the series the form shows (and the new one a change of
   * schedule started); else what the controller knows (its last load, and its writes since); else the read the form
   * was given, a view's whose controller may not have loaded it (spec §7.1).
   */
  #seriesAllowed(id: string): readonly SeriesAction[] {
    if (this.#seriesRights?.id === id) return this.#seriesRights.allowed;
    const known = this.controller.seriesAllowed(id);
    return known.length > 0 ? known : (this.#read?.series_allowed?.[id] ?? []);
  }

  setRepeat(repeat: Repeat): void {
    if (this.storedSeries && repeat.kind === 'none') return; // a series keeps repeating
    this.repeat = repeat;
    this.#set(this.draft);
  }

  setOnConflict(mode: OnConflict): void {
    this.onConflict = mode;
    this.#set(this.draft);
  }

  /** The body a new booking that repeats sends. */
  seriesBody(): SeriesInput {
    return seriesInput(this.draft, this.repeat, this.onConflict, this.hidden);
  }

  /** The body a series' changes send: what changed (spec §7.3). */
  seriesChanges(): SeriesPatch {
    const series = this.storedSeries;
    if (!series) throw new Error('Only a series has series changes.');
    return seriesPatch(this.draft, this.repeat, series, this.#storedRepeat, this.onConflict, this.hidden);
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
    this.seriesCheck = undefined;
    if (this.state === 'ready' && !this.readOnly && this.complete && this.changed) {
      this.checking = true;
      this.#checks.schedule();
    } else {
      this.checking = false;
      this.#checks.cancel();
    }
  }

  /** A check of what the form would save: the series when it writes one, else the booking. */
  async #checkNow(signal: AbortSignal): Promise<Checked> {
    return this.writesSeries
      ? { series: true, result: await this.#sendSeries({ dryRun: true, signal }) }
      : { series: false, result: await this.#send({ dryRun: true, signal }) };
  }

  #answered(checked: Checked): void {
    this.checking = false;
    if (checked.series) {
      this.seriesCheck = checked.result;
      this.#changed();
      return;
    }
    const result = checked.result;
    this.check = result;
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

  /**
   * Whether the draft can be saved: a type, a resource, times in order, the required fields (spec §4.5), and a repeat
   * choice with nothing wrong (spec §7.2).
   */
  get complete(): boolean {
    return isComplete(this.draft, this.type, this.hidden) && this.repeatProblem === undefined;
  }

  /** Whether there's anything to save: always for a new booking; for an edit or a series, a change. */
  get changed(): boolean {
    if (this.storedSeries) return Object.keys(this.seriesChanges()).some((key) => key !== 'on_conflict');
    return !this.stored || Object.keys(this.patch()).length > 0;
  }

  /** Whether closing the form would lose something: a new booking's draft isn't what it began with, or see `changed`. */
  get edited(): boolean {
    if (this.state !== 'ready' || this.readOnly) return false;
    return this.stored || this.storedSeries ? this.changed : this.#entered() !== this.#start;
  }

  /** What the draft holds, whatever is empty left out, to compare. */
  #entered(): string {
    return JSON.stringify([this.draft, this.repeat], (_, value) =>
      value === null || value === '' ? undefined : value,
    );
  }

  /** A new series, or a series' changes on the version the form shows. */
  #sendSeries(options: WriteOptions): Promise<SeriesResult> {
    const series = this.storedSeries;
    return series
      ? this.controller.updateSeries(series.id, this.seriesChanges(), { ...options, version: series.version })
      : this.controller.createSeries(this.seriesBody(), options);
  }

  /** Creates the booking, or sends an edit's changes (spec §4.4). */
  async save(): Promise<SaveResult> {
    this.#checks.cancel();
    this.checking = false;
    if (this.writesSeries) return this.#saveSeries();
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

  /** Creates the series, or sends its changes (spec §7.3); the form then holds the series, a new one after a schedule
   * change. */
  async #saveSeries(): Promise<SaveResult> {
    const stored = this.storedSeries;
    const type = this.type;
    const sentFields = this.draft.fields;
    const sending = this.#sendSeries({});
    this.saving = true;
    this.#changed();
    const result = await sending;
    this.saving = false;
    if (result.ok) {
      // Its maker sees its private fields, unless the answer hides what was sent (as for a booking).
      if (!stored) this.#seriesSeesPrivate = seesPrivate(type, sentFields, result.series.fields);
      this.#showSeries(result.series);
    } else if (stored && result.problem.status === 412) {
      this.saveProblem = await this.#rebaseSeries(stored);
      this.#recheck();
    } else {
      this.saveProblem = result.problem;
    }
    this.#changed();
    return result.ok ? { ok: true, series: result.series, created: !stored } : result;
  }

  /** After a 412 on a series: its new version, with the user's changes on top (as `#rebase` for a booking). */
  async #rebaseSeries(stored: Series): Promise<Problem> {
    const answer = await this.controller.getSeries(stored.id);
    if (!answer.ok) return answer.problem;
    const theirs = answer.series;
    const theirRepeat = repeatOf(theirs.rule, new Date(theirs.start), theirs.time_zone);
    this.#draft = rebaseDraft(this.draft, storedSeriesDraft(stored), storedSeriesDraft(theirs));
    if (sameRepeat(this.repeat, this.#storedRepeat)) this.repeat = theirRepeat;
    this.#storedRepeat = theirRepeat;
    this.storedSeries = theirs;
    this.revision += 1;
    return localProblem('ui.form.changed_elsewhere', 412);
  }

  /** Approves, declines or cancels the series' occurrences that haven't started (spec §7.3). */
  async actSeries(action: StatusAction, comment?: string): Promise<SeriesResult> {
    const stored = this.#editingSeries();
    this.#checks.cancel();
    this.checking = false;
    this.saving = true;
    this.#changed();
    const send = {
      approve: () => this.controller.approveSeries(stored.id, comment, { version: stored.version }),
      decline: () => this.controller.declineSeries(stored.id, comment, { version: stored.version }),
      cancel: () => this.controller.cancelSeries(stored.id, comment, { version: stored.version }),
    }[action];
    const result = await send();
    this.saving = false;
    if (result.ok) this.#showSeries(result.series);
    else await this.#seriesFailed(stored, result.problem);
    this.#changed();
    return result;
  }

  /** Deletes the series' occurrences that haven't started, and the series (spec §7.3); the form then only shows it. */
  async removeSeries(): Promise<RemoveResult> {
    const stored = this.#editingSeries();
    this.#checks.cancel();
    this.checking = false;
    this.saving = true;
    this.#changed();
    const result = await this.controller.removeSeries(stored.id, { version: stored.version });
    this.saving = false;
    if (result.ok) {
      this.deleted = true;
      this.seriesCheck = undefined;
      this.saveProblem = undefined;
    } else {
      await this.#seriesFailed(stored, result.problem);
    }
    this.#changed();
    return result;
  }

  async #seriesFailed(stored: Series, problem: Problem): Promise<void> {
    if (problem.status !== 412) {
      this.saveProblem = problem;
      return;
    }
    this.saveProblem = await this.#rebaseSeries(stored);
    this.#recheck();
  }

  #editingSeries(): Series {
    if (!this.storedSeries) throw new Error('The form shows no series.');
    return this.storedSeries;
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

  /**
   * Checks the booking out or returns it (M8 spec §5.1). The answer carries no actions: a check-out offers Return
   * next (the same right returns it), a return neither.
   */
  async handover(action: HandoverAction, body: { comment?: string; release?: boolean } = {}): Promise<StatusResult> {
    const stored = this.#editing();
    this.#checks.cancel();
    this.checking = false;
    this.saving = true;
    this.#changed();
    const options = { version: stored.version };
    const result =
      action === 'check_out'
        ? await this.controller.checkOut(stored.id, body.comment ? { comment: body.comment } : {}, options)
        : await this.controller.returnBooking(stored.id, body, options);
    this.saving = false;
    if (result.ok) {
      this.#show(result.booking);
      const others = this.allowed.filter((right) => right !== 'check_out' && right !== 'return');
      this.allowed = action === 'check_out' ? [...others, 'return'] : others;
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
