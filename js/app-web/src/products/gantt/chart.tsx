/**
 * A plan's chart (M12 spec §5.1, §5.3): `<os-gantt>` fed from the plan's store, its tools, and what each gesture on it
 * sends (§3.5). The element keeps what it is told: after a change it gets only what changed (`apply`), so a large plan
 * stays quick. A gesture sends the versions of the tasks as they were when it began.
 */
import ArrowBackOutlined from '@mui/icons-material/ArrowBackOutlined';
import ArrowForwardOutlined from '@mui/icons-material/ArrowForwardOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import type { GanttColumn, GanttDone, GanttZoom, OsGantt } from '@open-scheduler/elements/gantt';
import { Gantt } from '@open-scheduler/react/gantt';
import { type ReactNode, type SyntheticEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../../i18n/provider';
import { useNarrow } from '../../shell/narrow';
import { Dialog, DialogBody, DialogFoot } from '../../ui/dialog';
import {
  type ChartData,
  dataChanges,
  deleteOperations,
  drawOperation,
  editOperation,
  ganttData,
  placeOperation,
} from './chart-data';
import { newId, type Operation, type Task } from './data';
import type { NotSaved, PlanState, PlanStore } from './plan-store';
import { sendOrKeep, taskNow } from './task-dialog';
import { heldBy, percent, taskDates, type Words, when } from './words';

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

/** Each column's key, editor, label and width: narrow enough that a laptop's window leaves the chart its half. */
const COLUMNS = [
  ['number', undefined, 'app.gantt.chart.number', 44],
  ['name', 'text', 'app.gantt.task.name', 190],
  ['start', 'date', 'app.gantt.plan.form.start', 134],
  ['end', 'date', 'app.gantt.plan.form.end', 134],
  ['duration', 'number', 'app.gantt.task.duration', 104],
  ['progress', 'number', 'gantt.column.progress', 88],
] as const;

/** In a time plan a date has its time, "Dec 30, 2027, 12:00 PM", and a length its minutes: "12 hr, 30 min". */
const TIME_WIDTHS: Readonly<Record<string, number>> = { start: 196, end: 196, duration: 128 };

/** From this width of the chart's card on, there is room for "End" too. */
const ROOM_FOR_END = 1200;

/** A phone has room for the names beside the chart, and no more. */
const PHONE_WIDTH = 132;

/** What is to be deleted, and the revision of the plan as the reader was asked. */
type Deleting = ReturnType<typeof deleteOperations> & { seen: number };

export function ChartView(props: {
  store: PlanStore;
  state: PlanState;
  words: Words;
  /** Whether the reader may change the plan. */
  edits: boolean;
  /** The switch between the views, which shares its line with the chart's tools. */
  views: ReactNode;
  /** What stands beside the chart: the tasks without a date. */
  aside: ReactNode;
  onOpen(id: string, at?: { link: string }): void;
  onUndo(): void;
  onRefused(result: NotSaved): void;
  /** Tasks were deleted: what the page says of it; null once something else happens. */
  onDeleted(sentence: string | null): void;
  /** Something is about to change: what the page said before is over. */
  onActing(): void;
}) {
  const { store, state, words, edits } = props;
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
  const [zoom, setZoom] = useState<GanttZoom>(plan?.unit === 'time' ? 'hour' : 'week');
  const [critical, setCritical] = useState(false);
  const [asked, setAsked] = useState<Deleting | null>(null);
  const { unit, today } = words;

  const sync = useCallback(
    (again: readonly string[] = []) => {
      const element = node.current as OsGantt | null;
      const { phase, tasks, links } = store.state;
      if (!element || phase !== 'ready') return;
      const next = ganttData(tasks, links, edits, { unit, today });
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
    [store, edits, unit, today],
  );
  useEffect(() => {
    sync();
    return store.subscribe(() => sync());
  }, [store, sync]);

  const card = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    if (!card.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => setWide((entry?.contentRect.width ?? 0) >= ROOM_FOR_END));
    observer.observe(card.current);
    return () => observer.disconnect();
  }, []);

  const columns = useMemo<GanttColumn[]>(() => {
    const shown = COLUMNS.filter(([key]) => (narrow ? key === 'name' : wide || key !== 'end'));
    return shown.map(([key, editor, label, width]) => ({
      key,
      label: t(label),
      width: narrow ? PHONE_WIDTH : (words.unit === 'time' && TIME_WIDTHS[key]) || width,
      ...(editor && { editor }),
    }));
  }, [t, narrow, wide, words.unit]);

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

  const remove = async (deleting: Deleting) => {
    props.onDeleted(null);
    props.onActing();
    const result = await store.send(deleting.operations, deleting.seen);
    if (!result.ok) props.onRefused(result);
    else {
      props.onDeleted(
        t('app.gantt.chart.deleted', {
          // what was in a deleted group went with it
          count: deleting.operations.length + deleting.inside,
          name: deleting.first?.name ?? '',
        }),
      );
    }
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
  /** Null until it is drawn; its methods are there once its script has run. */
  const element = () => node.current as OsGantt | null;
  const named = (key: string) => ({ 'aria-label': t(key), title: t(key) });
  return (
    <>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, mb: 1.5 }}>
        {props.views}
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, ml: { sm: 'auto' } }}>
          <TextField
            select
            size="small"
            hiddenLabel
            value={zoom}
            onChange={(event) => setZoom(event.target.value as GanttZoom)}
            slotProps={{ select: { SelectDisplayProps: { 'aria-label': t('app.gantt.chart.zoom') } } }}
            sx={{ minWidth: '7rem' }}
          >
            {ZOOMS[words.unit].map((each) => (
              <MenuItem key={each} value={each}>
                {t(`app.gantt.chart.zoom.${each}`)}
              </MenuItem>
            ))}
          </TextField>
          <Box role="group" aria-label={t('app.gantt.chart.period')} sx={{ display: 'flex', gap: 0.5 }}>
            <IconButton {...named('app.gantt.chart.earlier')} onClick={() => element()?.scrollByPage?.(-1)}>
              <ArrowBackOutlined fontSize="small" />
            </IconButton>
            <Button onClick={() => element()?.scrollToDate?.(today)}>{t('app.gantt.chart.today')}</Button>
            <IconButton {...named('app.gantt.chart.later')} onClick={() => element()?.scrollByPage?.(1)}>
              <ArrowForwardOutlined fontSize="small" />
            </IconButton>
          </Box>
          <ToggleButton value="critical" size="small" selected={critical} onChange={() => setCritical(!critical)}>
            {t('app.gantt.chart.critical')}
          </ToggleButton>
        </Box>
      </Box>
      <Box
        sx={{ display: 'flex', flexDirection: { xs: 'column', xl: 'row' }, gap: 1.5, flex: '1 0 auto', minHeight: 0 }}
      >
        <Card
          ref={card}
          onPointerDownCapture={began}
          onKeyDownCapture={began}
          sx={{
            position: 'relative',
            flex: { xs: '1 0 auto', xl: '1 1 0' },
            order: { xl: 0, xs: 1 },
            minWidth: 0,
            minHeight: '24rem',
            // The element has a height of its own, which stands above `inset`.
            '& > os-gantt': { display: 'block', position: 'absolute', inset: 0, height: '100%' },
          }}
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
            showCritical={critical || undefined}
            onGanttPlace={({ detail: { id, done, ...to } }) =>
              onTask(id, done, (found) => placeOperation(found, to, words.unit))
            }
            onGanttEdit={({ detail: { id, key, value, done } }) => {
              const opened = typed.current;
              typed.current = null;
              onTask(id, done, (found) => editOperation(found, key, value, words.unit), opened);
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
            onGanttOpen={({ detail }) => props.onOpen(detail.id)}
            onGanttOpenLink={({ detail }) => {
              const link = store.state.links.find((each) => each.id === detail.id);
              if (link) props.onOpen(link.target_id, { link: link.id });
            }}
            onGanttDelete={({ detail }) => {
              const { byId, revision } = seen.current ?? store.state;
              const deleting = { ...deleteOperations(detail.ids, byId), seen: revision };
              if (deleting.group) setAsked(deleting);
              else if (deleting.first) remove(deleting);
            }}
          />
        </Card>
        {props.aside && (
          // Over the chart in a smaller window, which has no width to spare, and no higher than a few lines there.
          <Box
            sx={{
              flex: 'none',
              width: { xl: '15rem' },
              maxHeight: { xs: '8rem', xl: 'none' },
              overflowY: 'auto',
              order: { xl: 1, xs: 0 },
            }}
          >
            {props.aside}
          </Box>
        )}
      </Box>
      {asked?.group && (
        <Dialog title={t('app.gantt.plan.delete')} maxWidth="xs" onClose={() => setAsked(null)} parts>
          <DialogBody foot>
            {t('app.gantt.chart.deleteGroup', { count: asked.inside, name: asked.group.name })}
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
