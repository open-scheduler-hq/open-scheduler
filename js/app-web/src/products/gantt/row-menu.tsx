/**
 * The menu of a row (M12 spec §5.1), on the chart and in the list: what can be done with its task, or with all rows
 * that are chosen when it is asked for on one of them. The chart's element says for which and where (`os-gantt-menu`),
 * and the list has a button in each row. Who may change nothing can copy, and no more.
 */
import Box from '@mui/material/Box';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import type { PopoverActions } from '@mui/material/Popover';
import Typography from '@mui/material/Typography';
import { type RefObject, useCallback, useEffect, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ConfirmEntry, focusAfterRow, useFocusLater } from '../../admin/list';
import { useOnNavigation } from '../../routing/on-navigation';
import { TOUCH } from '../../theme/theme';
import { FLOATING } from '../../ui/floating';
import { focusedNow } from '../../ui/focus';
import { deleteOperations, saidOfDeleting } from './chart-data';
import type { Operation, Task } from './data';
import { type Parked, parkable, parking, saidOfParking } from './parked';
import type { NotSaved, PlanState, PlanStore } from './plan-store';
import { hiddenIn, type Shown } from './shown';
import { type DialogStart, kindOf } from './task-dialog';
import type { Words } from './words';

/** For which task the menu is asked, which rows are chosen with it, and where in the window. */
export interface MenuAsked {
  id: string;
  ids: readonly string[];
  x: number;
  y: number;
}

interface Asked extends MenuAsked {
  /** What had the focus, which gets it back. */
  from: HTMLElement | null;
  /** The plan as the reader saw it: what is deleted is what they meant. */
  seen: PlanState;
}

interface Entry {
  key: string;
  label: string;
  run(): void;
  /** Asked in the menu before it's done. */
  ask?: { question: string; yes: string };
  /** Said over it. */
  note?: string;
  /** The letter that does the same on the row, with Ctrl or Cmd. */
  letter?: 'C' | 'V';
}

/**
 * The menu, and what opens it: that says whether there is one for the task. `edits`: whether the reader may change the
 * plan.
 */
export function useRowMenu(props: {
  store: PlanStore | null;
  state: PlanState;
  words: Words;
  edits: boolean;
  /** What of a plan has a row: whoever deletes or parks a group is told how much of it has none. */
  shownOf(state: PlanState): Shown;
  onOpen(id: string): void;
  onAdd(place: NonNullable<DialogStart['place']>): void;
  /** Copies the tasks, in the press itself: a browser lets a page do that only then. */
  onCopy(ids: readonly string[]): void;
  onPaste(id: string): void;
  onDuplicate(id: string): void;
  /** Something is about to change: what the page said before is over. */
  onActing(): void;
  /** What was done, which one undo takes back. */
  onDone(sentence: string): void;
  /** Where that stands, for the focus when no row is left for it. */
  done: RefObject<HTMLElement | null>;
  onRefused(result: NotSaved): void;
}) {
  const { store, state, words, edits } = props;
  const { t } = words;
  const [asked, setAsked] = useState<Asked | null>(null);
  /** Each time it is another menu: one that still fades would keep the entry that had the focus. */
  const times = useRef(0);
  const shown = asked && state.byId.has(asked.id) ? asked : null;
  useEffect(() => {
    if (!asked || shown) return;
    // Somebody deleted its task: the menu doesn't come back with an undo of theirs.
    setAsked(null);
    if (asked.from?.isConnected) asked.from.focus({ preventScroll: true });
  }, [asked, shown]);
  const focusLater = useFocusLater();
  const onMenu = (at: MenuAsked): boolean => {
    if (!state.byId.has(at.id)) return false; // a heading, which is no task
    const from = focusedNow();
    times.current += 1;
    // At once: a key pressed right after the menu key is meant for the menu, not for the chart.
    flushSync(() => setAsked({ ...at, ids: at.ids.filter((id) => state.byId.has(id)), from, seen: state }));
    return true;
  };

  const act = async (operations: Operation[], said: (done: Parked) => string | null, seen?: number) => {
    if (!store) return;
    props.onActing();
    const before = store.state;
    const result = await store.send(operations, seen);
    if (!result.ok) props.onRefused(result);
    else {
      const sentence = said({ operations, tasks: result.tasks, before, after: store.state });
      if (sentence !== null) props.onDone(sentence);
    }
    return result.ok;
  };

  const entriesOf = ({ id, ids, seen, from }: Asked, task: Task): Entry[] => {
    const several = ids.length > 1;
    // Without those that somebody deleted since: what is left goes ahead.
    const chosen = several ? ids.filter((each) => state.byId.has(each)) : [id];
    const copies: Entry = {
      key: 'copy',
      label: several ? t('app.gantt.menu.copyAll', { count: chosen.length }) : t('app.gantt.menu.copy'),
      run: () => props.onCopy(chosen),
      letter: 'C',
    };
    if (!edits) return [copies];

    const unseen = (hidden: number) => hidden > 0 && t('app.gantt.view.hidden', { count: hidden });
    const { park, back, count, groups, together } = parkable(chosen, state.byId);
    const group = several ? undefined : groups[0];
    const deleting = deleteOperations(chosen, seen.byId);
    const gone = deleting.operations.length + deleting.inside;
    const hidden = hiddenIn(chosen, seen.byId, props.shownOf(seen));
    const deleted = () => saidOfDeleting(words, deleting, hidden);
    /** Parks `tasks`, `many` as they were chosen, or brings them back. It asks first where some of them have no row. */
    const parks = (tasks: readonly Task[], parked: boolean, many: number): Pick<Entry, 'run' | 'ask'> => {
      const run = () => act(parking(tasks, parked), (done) => saidOfParking(words, done, many, props.shownOf));
      const these = tasks.map((each) => each.id);
      const without = unseen(hiddenIn(these, state.byId, props.shownOf(state)));
      if (!without) return { run };
      const { inside } = deleteOperations(these, state.byId);
      const question =
        many === 1
          ? t(parked ? 'app.gantt.menu.parkGroup' : 'app.gantt.menu.backWhole', {
              name: tasks[0]?.name ?? '',
              count: inside,
            })
          : t(parked ? 'app.gantt.menu.parkInside' : 'app.gantt.menu.backInside', {
              count: tasks.length + inside - many,
            });
      const yes = t(parked ? 'app.gantt.menu.parkYes' : 'app.gantt.menu.backYes');
      return { run, ask: { question: `${question} ${without}`, yes } };
    };
    const remove = async () => {
      // The list's row goes with the button that has the focus; the chart sees to its own.
      const going = new Set(deleting.operations.flatMap((each) => ('id' in each ? [each.id] : [])));
      const goes = (key: string): boolean => {
        for (let at: string | null = key; at !== null; at = state.byId.get(at)?.parent_id ?? null) {
          if (going.has(at)) return true;
        }
        return false;
      };
      const beside = focusAfterRow(from, null, (key) => !goes(key));
      if (!(await act(deleting.operations, deleted, seen.revision))) return;
      focusLater(() => {
        const free = () => document.activeElement === document.body;
        if (free()) beside();
        if (free()) (props.done.current?.querySelector('button') ?? props.done.current)?.focus();
      });
    };

    const backGroup = (one: Task, key: string): Entry => ({
      key,
      label: t('app.gantt.menu.backGroup', { name: one.name }),
      ...parks([one], false, 1),
      ...(together && { note: t('app.gantt.menu.parkedWith', { name: one.name }) }),
    });

    if (several) {
      const others = gone - chosen.length;
      return [
        copies,
        ...(count > 0
          ? [{ key: 'park', label: t('app.gantt.menu.parkAll', { count }), ...parks(park, true, count) }]
          : []),
        ...(back.length > 0
          ? [
              {
                key: 'back',
                label: t('app.gantt.menu.backAll', { count: back.length }),
                ...parks(back, false, back.length),
              },
            ]
          : []),
        ...groups.map((one) => backGroup(one, `back-${one.id}`)),
        {
          key: 'delete',
          label: t('app.gantt.menu.deleteAll', { count: chosen.length }),
          run: remove,
          ...(others > 0 && {
            ask: {
              question: [t('app.gantt.menu.deleteInside', { count: others }), unseen(hidden)].filter(Boolean).join(' '),
              yes: t('app.gantt.menu.deleteThem'),
            },
          }),
        },
      ];
    }
    return [
      { key: 'edit', label: t('app.gantt.plans.edit'), run: () => props.onOpen(id) },
      {
        key: 'below',
        label: t('app.gantt.menu.below'),
        run: () => props.onAdd({ parent_id: task.parent_id, after: task }),
      },
      ...(task.milestone
        ? []
        : [{ key: 'in', label: t('app.gantt.menu.in'), run: () => props.onAdd({ parent_id: id, in: task }) }]),
      copies,
      { key: 'paste', label: t('app.gantt.menu.paste'), run: () => props.onPaste(id), letter: 'V' },
      {
        key: 'duplicate',
        label: t('app.gantt.copy.task', { kind: kindOf(task) }),
        run: () => props.onDuplicate(id),
      },
      group
        ? backGroup(group, 'park')
        : task.parked
          ? { key: 'park', label: t('app.gantt.menu.back'), ...parks([task], false, 1) }
          : { key: 'park', label: t('app.gantt.menu.park'), ...parks([task], true, 1) },
      {
        key: 'delete',
        label: t('app.gantt.plan.delete'),
        run: remove,
        ...(task.group && {
          ask: {
            question: [t('app.gantt.chart.deleteGroup', { count: deleting.inside, name: task.name }), unseen(hidden)]
              .filter(Boolean)
              .join(' '),
            yes: t('app.gantt.plan.deleteYes'),
          },
        }),
      },
    ];
  };

  const task = shown ? state.byId.get(shown.id) : undefined;
  const menu = (
    <RowMenu
      key={times.current}
      asked={shown}
      words={words}
      label={
        shown && shown.ids.length > 1
          ? t('app.gantt.menu.chosen', { count: shown.ids.filter((id) => state.byId.has(id)).length })
          : t('app.gantt.plan.moreFor', { name: task?.name ?? '' })
      }
      entries={shown && task ? entriesOf(shown, task) : []}
      onClose={() => setAsked(null)}
    />
  );
  return { menu, onMenu };
}

const isMac = () => /^(Mac|iP)/.test(navigator.platform);

function RowMenu(props: {
  asked: Asked | null;
  words: Words;
  label: string;
  entries: readonly Entry[];
  onClose(): void;
}) {
  const { asked, onClose } = props;
  const { t } = props.words;
  /** As it was last: it's still there while it fades. */
  const last = useRef(props);
  if (asked) last.current = props;
  const { entries, label, asked: at } = last.current;
  const noteId = useId();
  useOnNavigation(onClose);

  const from = asked?.from;
  const close = useCallback(() => {
    // Gone before anything else opens, which then finds the focus where it was before the menu.
    flushSync(onClose);
    if (from?.isConnected) from.focus({ preventScroll: true });
  }, [onClose, from]);

  const menu = useRef<PopoverActions>(null);
  // A question makes the menu larger: it finds its place anew.
  const placed = useCallback((paper: HTMLElement | null) => {
    if (!paper || typeof ResizeObserver === 'undefined') return;
    const sizes = new ResizeObserver(() => menu.current?.updatePosition());
    sizes.observe(paper);
    return () => sizes.disconnect();
  }, []);

  return (
    <Menu
      {...FLOATING}
      action={menu}
      open={asked !== null}
      anchorReference="anchorPosition"
      anchorPosition={{ left: at?.x ?? 0, top: at?.y ?? 0 }}
      onClose={close}
      // What had the focus may stand inside the chart's element, where MUI doesn't look.
      disableRestoreFocus
      onContextMenu={(event) => {
        // On it, or after the menu key: the browser has one of its own there. Beside it: that closes it, and is meant
        // for what lies there, as with any other menu.
        event.preventDefault();
        if (event.target instanceof Element && event.target.closest('[role="menu"]')) return;
        const layer = event.currentTarget;
        close();
        pressUnder(layer, event);
      }}
      slotProps={{
        list: { 'aria-label': label },
        paper: { ref: placed, sx: { minWidth: 200, maxWidth: 'min(360px, 100% - 32px)' } },
      }}
    >
      {entries.flatMap(({ key, label: text, run, ask, note, letter }) => [
        note && (
          <Typography
            key={`${key}-note`}
            component="li"
            role="presentation"
            id={noteId}
            variant="body2"
            sx={{ px: 1.25, pt: 1, pb: 0.5, color: 'text.secondary', overflowWrap: 'anywhere' }}
          >
            {note}
          </Typography>
        ),
        ask ? (
          <ConfirmEntry
            key={key}
            label={text}
            question={ask.question}
            confirm={ask.yes}
            onConfirm={run}
            close={close}
          />
        ) : (
          <MenuItem
            key={key}
            aria-describedby={note ? noteId : undefined}
            aria-keyshortcuts={letter && `${isMac() ? 'Meta' : 'Control'}+${letter}`}
            onClick={() => {
              close();
              run();
            }}
            sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}
          >
            {text}
            {letter && (
              <Box
                component="span"
                aria-hidden
                sx={{ ml: 'auto', pl: 3, color: 'text.secondary', whiteSpace: 'nowrap', [TOUCH]: { display: 'none' } }}
              >
                {isMac() ? `⌘${letter}` : t('app.gantt.menu.key', { key: letter })}
              </Box>
            )}
          </MenuItem>
        ),
      ])}
    </Menu>
  );
}

/** Presses the right button on what lies under `layer` at the event's place, as far as the page's own parts hear it. */
function pressUnder(layer: HTMLElement, { clientX, clientY }: { clientX: number; clientY: number }): void {
  // It still fades over the page.
  layer.style.pointerEvents = 'none';
  let at = document.elementFromPoint(clientX, clientY);
  for (let inner = at; inner; ) {
    at = inner;
    inner = inner.shadowRoot?.elementFromPoint(clientX, clientY) ?? null;
    if (inner === at) break;
  }
  const where = { clientX, clientY, button: 2, bubbles: true, cancelable: true, composed: true } as const;
  // All of a press, as the chart chooses the row with its beginning.
  at?.dispatchEvent(new PointerEvent('pointerdown', { ...where, pointerType: 'mouse', buttons: 2 }));
  at?.dispatchEvent(new MouseEvent('mousedown', { ...where, buttons: 2 }));
  at?.dispatchEvent(new PointerEvent('pointerup', { ...where, pointerType: 'mouse' }));
  at?.dispatchEvent(new MouseEvent('mouseup', where));
  at?.dispatchEvent(new PointerEvent('contextmenu', { ...where, pointerType: 'mouse' }));
}
