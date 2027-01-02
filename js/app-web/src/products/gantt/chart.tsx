/**
 * A plan's chart (M12 spec §5.1, §5.3): `<os-gantt>` fed from the plan's store, its tools, and what each gesture on it
 * sends (§3.5). The element keeps what it is told: after a change it gets only what changed (`apply`), so a large plan
 * stays quick. A gesture sends the versions of the tasks as they were when it began.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import type { GanttColumn, GanttDone, GanttZoom, OsGantt } from '@open-scheduler/elements/gantt';
import { Gantt } from '@open-scheduler/react/gantt';
import {
  type ReactNode,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../i18n/provider';
import { useNarrow } from '../../shell/narrow';
import { Dialog, DialogBody, DialogFoot } from '../../ui/dialog';
import { Moves } from '../../ui/plan-bar';
import { Room } from '../../ui/plan-page';
import {
  type ChartData,
  dataChanges,
  deleteOperations,
  drawOperation,
  editOperation,
  editorOf,
  ganttData,
  numberWidth,
  OWN,
  placeOperation,
  saidOfDeleting,
} from './chart-data';
import type { ChosenView } from './chosen-view';
import { newId, type Operation, type Settings, type Task } from './data';
import { drawnPeriods } from './periods';
import type { NotSaved, PlanState, PlanStore } from './plan-store';
import type { MenuAsked } from './row-menu';
import { isKey, type Key } from './rows';
import { hiddenIn } from './shown';
import { sendOrKeep, taskNow } from './task-dialog';
import { asItIs, isWhole } from './view-state';
import { columnLabel } from './view-words';
import { heldBy, ourWord, percent, periodText, taskDates, type Words, when } from './words';

/** After this long the element is told that the answer comes later; by itself it puts a bar back after 30 seconds. */
const PATIENCE_MS = 20_000;

/** Whether `at` belongs to an open cell: its editor, or a calendar that opened from it. */
const inEditor = (at: EventTarget | null | undefined): boolean =>
  at instanceof Element && at.closest('.b-editor, .b-float-root') !== null;

const isField = (target: EventTarget | undefined): boolean =>
  target instanceof HTMLElement && target.matches('input, textarea, select, [contenteditable="true"]');

/** Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z, wherever the page has the focus; in a text field and a dialog they're the field's. */
export function useUndoKeys(run: ((kind: 'undo' | 'redo') => void) | null): void {
  useEffect(() => {
    if (!run) return;
    const pressed = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 'z') return;
      const [at] = event.composedPath();
      if (isField(at) || (at instanceof Element && at.closest('[role="dialog"], [role="alertdialog"]'))) return;
      event.preventDefault();
      run(event.shiftKey ? 'redo' : 'undo');
    };
    window.addEventListener('keydown', pressed);
    return () => window.removeEventListener('keydown', pressed);
  }, [run]);
}

const ZOOMS: Record<'day' | 'time', GanttZoom[]> = {
  day: ['day', 'week', 'month', 'quarter', 'year'],
  time: ['hour', 'day', 'week', 'month'],
};

/**
 * Each column's key, editor, label and width: narrow enough that all but the end have room in a laptop's window. The
 * numbers' column is as wide as the longest of them needs (`numberWidth`).
 */
const COLUMNS = [
  ['number', undefined, 'app.gantt.chart.number', 0],
  ['name', 'text', 'app.gantt.task.name', 198],
  ['start', 'date', 'app.gantt.plan.form.start', 134],
  ['end', 'date', 'app.gantt.plan.form.end', 134],
  ['duration', 'number', 'app.gantt.task.duration', 92],
  ['progress', 'number', 'gantt.column.progress', 108],
] as const;

/** The status and the plan's own fields stand behind those, as wide as what is usually in them, or as their names. */
const STATUS_WIDTH = 112;
const OWN_WIDTHS: Readonly<Record<string, number>> = { number: 104, date: 124, boolean: 88, select: 124 };
const OWN_WIDTH = 150;
const ownWidth = ({ type, label }: Settings['fields'][number]) =>
  Math.max(OWN_WIDTHS[type] ?? OWN_WIDTH, Math.min(200, 32 + label.length * 8));

/** In a time plan a date has its time, "Dec 30, 2027, 12:00 PM", and a length its minutes: "12 hr, 30 min". */
const TIME_WIDTHS: Readonly<Record<string, number>> = { start: 196, end: 196, duration: 128 };

/** What only a view shows: read there, but for the deadline. */
const MARK_WIDTHS: Readonly<Partial<Record<Key, number>>> = {
  slack: 96,
  critical: 88,
  late: 96,
  parked: 120,
  milestone: 112,
};

/** From this width of the chart on, there is room for "End" too. */
const ROOM_FOR_END = 1200;

/** A phone has room for the names beside the chart, and no more. */
const PHONE_WIDTH = 132;

/** The columns behind ours, each of which a view may have or not: the status, the plan's own fields, and the marks. */
function ownColumns({ t, unit }: Words, { statuses, fields }: Settings): GanttColumn[] {
  return [
    {
      key: 'status',
      label: t('app.gantt.dialog.status'),
      width: STATUS_WIDTH,
      editor: 'select',
      options: statuses.map(({ key, name }) => ({ value: key, label: name })),
    },
    ...fields.map((field): GanttColumn => {
      const editor = editorOf(field);
      const options =
        field.type === 'boolean'
          ? [true, false].map((of) => ({ value: String(of), label: t(`app.gantt.value.${of ? 'yes' : 'no'}`) }))
          : (field.options ?? []);
      return {
        key: OWN + field.key,
        label: field.label,
        width: ownWidth(field),
        ...(editor && { editor }),
        ...(editor === 'select' && { options }),
      };
    }),
    { key: 'deadline', label: columnLabel(t, 'deadline', fields), width: unit === 'time' ? 196 : 134, editor: 'date' },
    ...Object.entries(MARK_WIDTHS).map(
      ([key, width]): GanttColumn => ({ key, label: columnLabel(t, key as Key, fields), width }),
    ),
  ];
}

/** What is to be deleted, and the revision of the plan as the reader was asked. */
type Deleting = ReturnType<typeof deleteOperations> & { seen: number };

export function ChartView(props: {
  store: PlanStore;
  state: PlanState;
  words: Words;
  /** What of the plan shows, and how. */
  view: ChosenView;
  /** The columns the table has; a phone's has the name alone. */
  columns: readonly Key[];
  /** In the place of the chart: why there is nothing in it. */
  nothing: ReactNode;
  /** Whether the chart has room for every column of the plan as it is. */
  onRoom(wide: boolean): void;
  /** Whether the reader may change the plan. */
  edits: boolean;
  /** Where the chart's tools go: into the bar over it, which has the page's own too. */
  bar: HTMLElement | null;
  onOpen(id: string, at?: { link: string }): void;
  onUndo(): void;
  /** Shows a row's menu; whether there is one. */
  onMenu?: ((asked: MenuAsked) => boolean) | undefined;
  onRefused(result: NotSaved): void;
  /** Something was typed that can't be saved, and the chart that would say so is gone. */
  onLost(sentence: string): void;
  /** A cell is open to type in. */
  onTyping(): void;
  /** The chart goes, and the keyboard was on it: the task whose row it was on, or null. */
  onGone(id: string | null): void;
  /** Tasks were deleted: what the page says of it; null once something else happens. */
  onDeleted(sentence: string | null): void;
  /** Something is about to change: what the page said before is over. */
  onActing(): void;
}) {
  const { store, state, words, edits, view } = props;
  const { now, of, colors, widths } = view;
  const { tag, translator } = useI18n();
  const { t } = words;
  const narrow = useNarrow();
  const plan = state.plan;
  const node = useRef<HTMLElement>(null);
  const given = useRef<ChartData | null>(null);
  /** The plan as it was when the pointer went down, a key outside a text field, or a cell was opened to type in. */
  const seen = useRef<PlanState | null>(null);
  /** The same for the cell that stood open when the reader began something else, which saves what they typed in it. */
  const typed = useRef<PlanState | null>(null);
  /** Stops waiting for the editor that a Tab opens. */
  const stop = useRef<() => void>(() => undefined);
  const zoom = ZOOMS[words.unit].find((each) => each === now.zoom) ?? asItIs(words.unit).zoom;
  /** The first and the last day in view. */
  const [inView, setInView] = useState<{ start: string; end: string } | null>(null);
  const period = useMemo(
    () => inView && periodText(words, inView.start, inView.end, zoom === 'hour'),
    [inView, words, zoom],
  );
  const [asked, setAsked] = useState<Deleting | null>(null);
  const { today } = words;
  const settings = plan?.settings;

  const sync = useCallback(
    (again: readonly string[] = []) => {
      const element = node.current as OsGantt | null;
      const { phase, tasks, links, plan: shown } = store.state;
      if (!element || phase !== 'ready' || !shown) return;
      const { rows, filtered } = of({ tasks, settings: shown.settings });
      // Nothing is found: the page says so in the place of the chart, which stays as it was under it. Nor does it hear
      // that its last row goes, so what somebody is typing there is ended here.
      if (rows?.length === 0 && tasks.length > 0) {
        element.finishEditing?.();
        return;
      }
      const look = { rows, filtered, color: colors.of, columns: props.columns };
      const next = ganttData(tasks, links, edits, words, shown.settings, look);
      // Until the element's script has run there's no `apply`; the lists themselves wait for it.
      if (!given.current || typeof element.apply !== 'function') {
        element.tasks = next.tasks;
        element.links = next.links;
      } else {
        const changes = dataChanges(given.current, next, again);
        if (changes) element.apply(changes);
      }
      given.current = next;
    },
    [store, edits, words, of, colors, props.columns],
  );
  useEffect(() => {
    sync();
    return store.subscribe(() => sync());
  }, [store, sync]);

  const { onLost, onTyping, onGone } = props;
  const hears = useRef({ onLost, onTyping, onGone });
  hears.current = { onLost, onTyping, onGone };
  // The chart may go by itself, as where the window gets too narrow for it: what is being typed is sent before, while
  // the page still hears the element.
  useLayoutEffect(
    () => () => {
      const element = node.current as OsGantt | null;
      const [focused, task] = [element !== null && document.activeElement === element, element?.selected?.[0]];
      const sentence = element?.finishEditing?.();
      if (sentence) hears.current.onLost(sentence);
      if (focused) hears.current.onGone(task ?? null);
    },
    [],
  );

  // The focus moves within the element's shadow, so nothing outside hears of it.
  useEffect(() => {
    const typing = ({ target }: Event) => {
      if (target instanceof Element && isField(target) && inEditor(target)) hears.current.onTyping();
    };
    const listening = new AbortController();
    customElements.whenDefined('os-gantt').then(() => {
      node.current?.shadowRoot?.addEventListener('focusin', typing, { capture: true, signal: listening.signal });
    });
    return () => listening.abort();
  }, []);

  const instead = useRef<HTMLDivElement>(null);
  const empty = Boolean(props.nothing);
  useLayoutEffect(() => {
    // The chart is hidden now, and with it what had the focus: before that is nowhere, it goes to what says why.
    if (empty && document.activeElement === node.current) instead.current?.focus();
  }, [empty]);

  const periods = useMemo(() => drawnPeriods(state.periods), [state.periods]);

  const room = useRef<HTMLDivElement>(null);
  const { onRoom } = props;
  useEffect(() => {
    if (!room.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => onRoom((entry?.contentRect.width ?? 0) >= ROOM_FOR_END));
    observer.observe(room.current);
    return () => observer.disconnect();
  }, [onRoom]);

  const numbers = useMemo(() => numberWidth(state.tasks), [state.tasks]);
  const columns = useMemo<GanttColumn[]>(() => {
    const wanted = { ...(words.unit === 'time' && TIME_WIDTHS), number: numbers };
    const ours = COLUMNS.map(([key, editor, label, width]) => ({
      key,
      label: t(label),
      width: narrow ? PHONE_WIDTH : ((wanted as Readonly<Record<string, number>>)[key] ?? width),
      ...(editor && { editor }),
    }));
    if (narrow || !settings) return ours.filter(({ key }) => key === 'name');
    const known = new Map([...ours, ...ownColumns(words, settings)].map((column) => [column.key, column]));
    return props.columns.flatMap((key) => {
      const [column, width] = [known.get(key), now.columns.find((each) => each.key === key)?.width ?? widths[key]];
      return column ? [{ ...column, ...(width !== undefined && { width }) }] : [];
    });
  }, [t, words, narrow, settings, numbers, props.columns, now.columns, widths]);
  const own = settings?.words;
  /** What the chart calls a task; its own word where the plan has none. */
  const called = useMemo(
    () =>
      own?.task || own?.tasks
        ? { task: own.task || ourWord(t, 'task'), tasks: own.tasks || ourWord(t, 'tasks') }
        : undefined,
    [own, t],
  );

  const context = useRef({ words, t });
  context.current = { words, t };
  const tooltip = useCallback(
    (id: string): string => {
      const { words: said } = context.current;
      const { byId, links, plan: shown } = store.state;
      const task = byId.get(id);
      if (!task || !shown) return '';
      return [
        task.name,
        taskDates(said, task),
        task.progress > 0 && said.t('app.gantt.task.done', { progress: percent(said, task.progress) }),
        task.deadline && said.t('gantt.deadline', { date: when(said, task.deadline) }),
        heldBy(said, shown, task, byId, links),
      ]
        .filter(Boolean)
        .join('\n');
    },
    [store],
  );

  const task = (id: string, as = seen.current): Task | undefined => as?.byId.get(id) ?? store.state.byId.get(id);

  const sentence = (result: NotSaved): string | undefined => {
    const fault = result.faults[0];
    if (fault) return translator.t(fault.code, fault.params);
    if (!result.problem) return undefined;
    const theirs = result.conflict?.tasks[0];
    return [translator.formatProblem(result.problem), theirs && taskNow(words, theirs)].filter(Boolean).join(' ');
  };

  /** Sends what the hand did and answers the element: first what the server made of it, then yes or no. */
  const send = async (operation: Operation | null, done: GanttDone) => {
    if (!operation) return done(false);
    props.onDeleted(null);
    props.onActing();
    const again = 'id' in operation ? [operation.id] : [];
    const result = await sendOrKeep(
      store,
      [operation],
      (late) => {
        sync(again);
        if (!late.ok) props.onRefused(late);
      },
      PATIENCE_MS,
    );
    sync(again);
    if (!node.current && result !== 'kept' && !result.ok) props.onRefused(result); // it was typed as the chart went
    // The element would take no answer for a no, and ask to try again what is sent all the same.
    if (result === 'kept') done(false, t('app.gantt.dialog.later'));
    else if (result.ok) {
      const notes = result.notes.map(({ code, params }) => translator.t(code, params)).join(' ');
      done(true, notes || undefined);
    } else done(false, sentence(result));
  };
  /** For a task that may be gone by now. */
  const onTask = (id: string, done: GanttDone, make: (task: Task) => Operation | null, as?: PlanState | null) => {
    const found = task(id, as ?? undefined);
    return send(found ? make(found) : null, done);
  };

  /** How much of what is to be deleted the reader doesn't see. */
  const hiddenAmong = ({ operations }: Deleting) =>
    settings
      ? hiddenIn(
          operations.flatMap((each) => ('id' in each ? [each.id] : [])),
          state.byId,
          of({ tasks: state.tasks, settings }),
        )
      : 0;

  const remove = async (deleting: Deleting) => {
    props.onDeleted(null);
    props.onActing();
    const unseen = hiddenAmong(deleting);
    const result = await store.send(deleting.operations, deleting.seen);
    if (!result.ok) props.onRefused(result);
    else props.onDeleted(saidOfDeleting(words, deleting, unseen));
  };

  /** After a Tab: the next cell shows its task as it is when it opens. Not so the time beside the day it had before. */
  const follow = (from: Element) => {
    const [root, editor] = [from.getRootNode(), from.closest('.b-editor')];
    const heard = ({ target }: Event) => {
      if (!(target instanceof Element) || !isField(target)) return;
      stop.current();
      const next = target.closest('.b-editor');
      if (next && next !== editor) seen.current = store.state;
    };
    root.addEventListener('focusin', heard, true);
    stop.current = () => root.removeEventListener('focusin', heard, true);
  };
  useEffect(() => () => stop.current(), []);

  const began = (event: SyntheticEvent) => {
    const at = event.nativeEvent.composedPath()[0];
    stop.current();
    // In an open cell, its calendar included, the reader goes on with what it showed them.
    if (isField(at) || inEditor(at)) {
      if (at instanceof Element && 'key' in event && event.key === 'Tab') follow(at);
      return;
    }
    // The chart holds the open cell while it draws its rows anew, and the key with it.
    if (element()?.editing && !inEditor(node.current?.shadowRoot?.activeElement)) return;
    typed.current = inEditor(node.current?.shadowRoot?.activeElement) ? (typed.current ?? seen.current) : null;
    seen.current = store.state;
  };

  const readOnly = !edits || narrow;
  const whole = isWhole(now);
  const hidden = asked ? hiddenAmong(asked) : 0;
  /** Null until it is drawn; its methods are there once its script has run. */
  const element = () => node.current as OsGantt | null;
  return (
    <>
      {props.bar &&
        createPortal(
          <>
            <Moves
              label={t('app.gantt.chart.period')}
              today={t('app.gantt.chart.today')}
              back={t('app.gantt.chart.back')}
              forward={t('app.gantt.chart.forward')}
              onToday={() => element()?.scrollToDate?.(today)}
              onStep={(by) => element()?.scrollByPage?.(by)}
            />
            {/* As wide for every period, so that what follows stands still. The chart itself reads out where it went. */}
            <Typography
              variant="h3"
              component={period ? 'h2' : 'div'}
              sx={{
                flex: { xs: '1 1 8rem', sm: '0 0 auto' },
                minWidth: { xs: 0, sm: '9.75rem' },
                fontSize: '0.875rem',
              }}
            >
              {period}
            </Typography>
            <TextField
              select
              size="small"
              hiddenLabel
              value={zoom}
              onChange={(event) => view.change({ zoom: event.target.value as GanttZoom })}
              slotProps={{ select: { SelectDisplayProps: { 'aria-label': t('app.gantt.chart.zoom') } } }}
              sx={{ width: 'auto', minWidth: '6.5rem' }}
            >
              {ZOOMS[words.unit].map((each) => (
                <MenuItem key={each} value={each}>
                  {t(`app.gantt.chart.zoom.${each}`)}
                </MenuItem>
              ))}
            </TextField>
          </>,
          props.bar,
        )}
      <Room
        ref={room}
        onPointerDownCapture={began}
        onKeyDownCapture={began}
        sx={props.nothing ? { '& > os-gantt': { visibility: 'hidden' } } : {}}
      >
        <Gantt
          ref={node}
          columns={columns}
          tooltip={tooltip}
          unit={words.unit}
          timeZone={words.zone}
          locale={tag}
          theme="auto"
          zoom={zoom}
          today={today}
          readOnly={readOnly || undefined}
          showCritical={now.critical || undefined}
          fixedOrder={!whole || undefined}
          words={called}
          periods={periods}
          onGanttResize={({ detail: { key, width } }) => {
            // A phone's only column isn't as wide as any view has it.
            if (isKey(key) && !narrow) view.pull(key, Math.round(width));
          }}
          onGanttPlace={({ detail: { id, done, ...to } }) =>
            onTask(id, done, (found) => placeOperation(found, to, words.unit))
          }
          onGanttEdit={({ detail: { id, key, value, done } }) => {
            const opened = typed.current;
            typed.current = null;
            onTask(id, done, (found) => editOperation(found, key, value, words.unit, settings?.fields), opened);
          }}
          onGanttDraw={({ detail: { id, done, ...drawn } }) => {
            const found = id === null ? undefined : task(id);
            const make = () => drawOperation(found, drawn, words.unit, t('app.gantt.chart.newTask'), newId());
            send(id !== null && !found ? null : make(), done);
          }}
          onGanttLink={({ detail: { source, target, type, done } }) =>
            send({ op: 'link.add', id: newId(), source_id: source, target_id: target, type, lag: 0 }, done)
          }
          onGanttMove={({ detail: { id, parentId, afterId, done } }) =>
            onTask(id, done, (found) => ({
              op: 'task.move',
              id,
              version: found.version,
              parent_id: parentId,
              after_id: afterId,
            }))
          }
          onGanttShown={({ detail: { start, end } }) =>
            setInView((was) => (was && was.start === start && was.end === end ? was : { start, end }))
          }
          onGanttOpen={({ detail: { id } }) => {
            if (store.state.byId.has(id)) props.onOpen(id); // a heading is no task
          }}
          onGanttOpenLink={({ detail }) => {
            const link = store.state.links.find((each) => each.id === detail.id);
            if (link) props.onOpen(link.target_id, { link: link.id });
          }}
          onGanttMenu={(event) => {
            if (props.onMenu?.(event.detail)) event.preventDefault();
          }}
          onGanttDelete={({ detail }) => {
            const { byId, revision } = seen.current ?? store.state;
            const deleting = { ...deleteOperations(detail.ids, byId), seen: revision };
            if (deleting.group) setAsked(deleting);
            else if (deleting.first) remove(deleting);
          }}
        />
        {props.nothing && (
          <Box ref={instead} tabIndex={-1} sx={{ position: 'absolute', inset: 0, overflowY: 'auto', p: 2 }}>
            {props.nothing}
          </Box>
        )}
      </Room>
      {asked?.group && (
        <Dialog title={t('app.gantt.plan.delete')} maxWidth="xs" onClose={() => setAsked(null)} parts>
          <DialogBody foot>
            {[
              t('app.gantt.chart.deleteGroup', { count: asked.inside, name: asked.group.name }),
              hidden > 0 && t('app.gantt.view.hidden', { count: hidden }),
            ]
              .filter(Boolean)
              .join(' ')}
          </DialogBody>
          <DialogFoot>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, justifyContent: 'flex-end' }}>
              <Button variant="text" onClick={() => setAsked(null)}>
                {t('app.cancel')}
              </Button>
              <Button
                color="error"
                variant="contained"
                onClick={() => {
                  setAsked(null);
                  remove(asked);
                }}
              >
                {t('app.gantt.plan.deleteYes')}
              </Button>
            </Box>
          </DialogFoot>
        </Dialog>
      )}
    </>
  );
}
