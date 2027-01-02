/**
 * One plan (`?plan=<id>`, M12 spec §5.1): its name, dates and progress; Undo, Redo, Add task and, for its managers, a
 * menu; its tasks as a list, and its history (`&view=history`). What is read and sent comes from `usePlan`
 * (use-plan.ts). What the server doesn't take is said as a sentence, and the plan shows as it is.
 */
import MoreHorizOutlined from '@mui/icons-material/MoreHorizOutlined';
import RedoOutlined from '@mui/icons-material/RedoOutlined';
import UndoOutlined from '@mui/icons-material/UndoOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import MenuItem from '@mui/material/MenuItem';
import type { Theme } from '@mui/material/styles';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import useMediaQuery from '@mui/material/useMediaQuery';
import type { Problem } from '@open-scheduler/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { ConfirmEntry, useFocusLater } from '../../admin/list';
import { StatusLine } from '../../admin/status-line';
import { problemOf, unwrap } from '../../api/problems';
import { useI18n } from '../../i18n/provider';
import { usePageQuery, useQueryDialog } from '../../routing/dialog-address';
import { useClients } from '../../session/session';
import { useNarrow } from '../../shell/narrow';
import { AddButton } from '../../ui/add-button';
import { Empty } from '../../ui/empty';
import { useFocusRow } from '../../ui/focus-row';
import { Loaded } from '../../ui/loaded';
import { MenuButton } from '../../ui/menu-button';
import { Notice } from '../../ui/notice';
import { Page } from '../../ui/page';
import { Bar, BarIcon } from '../../ui/plan-bar';
import { NARROWEST } from '../../ui/plan-page';
import { ChartView, useUndoKeys } from './chart';
import { NO_SETTINGS, useChosenView } from './chosen-view';
import { useCopyPaste } from './copy-paste';
import { CopyPlanDialog, SaveTemplateDialog } from './copy-plan';
import { CopyTaskDialog, useFocusTask } from './copy-task';
import { type ChangeNote, type GanttOut, mayEdit, ONE_PLAN, type Operation, type OwnWords, type Task } from './data';
import { Done, type Said, UnderDone } from './done';
import { Facts } from './facts';
import { History } from './history';
import { Legend } from './legend';
import { MembersDialog } from './members';
import { PARKED, type Parked, parkedTasks, parks, saidOfParking, sayingParked } from './parked';
import { PeriodsDialog, PeriodsLine } from './periods';
import { PlanDialog } from './plan-form';
import { PlanSettingsDialog } from './plan-settings';
import type { NotSaved, PlanState, PlanStore, Result } from './plan-store';
import { useRowMenu } from './row-menu';
import { changedUnseen, hiddenIn } from './shown';
import { type DialogStart, HiddenInside, sendOrKeep, TaskDialog, taskNow } from './task-dialog';
import { TaskList } from './task-list';
import { Unscheduled, withoutDate } from './unscheduled';
import { usePlan } from './use-plan';
import { useViews } from './use-views';
import { isWhole } from './view-state';
import { ViewTools } from './view-tools';
import { percent, planDates, settingsTotals, type Words, withWords } from './words';

/** What wasn't taken: why, the task somebody else changed, and the change an undo or a redo may leave out. */
interface Refused {
  problem: Problem;
  theirs?: Task | undefined;
  skip: { kind: 'undo' | 'redo'; change: string } | null;
  /** The task whose dialog had let go of the change. */
  name?: string;
  /** The view that wasn't saved. */
  view?: string;
}

/**
 * From 1280 px on the bar is one line, in every language and whatever is chosen: up to 1600 px what is in it stands
 * closer together, and the chosen view's name is as long as there is room. "Today" and the arrows are as Leave's.
 */
const CLOSE = '@media (min-width: 80em) and (max-width: 99.99em)';
const ONE_LINE = {
  '@media (min-width: 80em)': { flexWrap: 'nowrap', '& > :not([data-view])': { flexShrink: 0 } },
  [CLOSE]: {
    '& > .MuiButton-root, & > .MuiToggleButton-root, & > [data-view] > .MuiButton-root': { paddingInline: '9px' },
    '& > .MuiButton-root > .MuiButton-startIcon': { display: 'none' },
  },
} as const;
const NO_WORDS: OwnWords = {};

/** The moment it is, anew each minute: where a time plan's "now" stands. */
function useMinute(): string {
  const [now, setNow] = useState(() => new Date().toISOString());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date().toISOString()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function PlanView(props: { gantt: GanttOut; planId: string; back: string; title: string }) {
  const { t: plain, tag, translator } = useI18n();
  const { products } = useClients();
  const navigate = useNavigate();
  const views = useViews(props.planId, props.gantt.user_id);
  const { store: plans, state } = usePlan(props.gantt.workspace_id, props.planId, views.read);
  const [query, setQuery] = usePageQuery();
  const task = useQueryDialog('task');
  const [editing, setEditing] = useState(false);
  const [people, setPeople] = useState(false);
  const [settling, setSettling] = useState(false);
  const [marking, setMarking] = useState(false);
  /** Where the chart puts its tools. */
  const [bar, setBar] = useState<HTMLElement | null>(null);
  // A copy that was just made says so itself.
  const [said, setSaid] = useState<string | null>((useLocation().state as { said?: string } | null)?.said ?? null);
  /** What is made from the plan: a template, or another plan like it. */
  const [making, setMaking] = useState<'template' | 'copy' | null>(null);
  /** The task, or the group, whose copy is asked for, kept as it was if somebody deletes it meanwhile. */
  const [copying, setCopying] = useState<Task | null>(null);
  // The browser's Forward opens the task's dialog again: the copy's gives way to it, and doesn't wait behind it.
  useEffect(() => {
    if (task.value !== null) setCopying(null);
  }, [task.value]);
  const [refused, setRefused] = useState<Refused | null>(null);
  /** What was deleted, parked, copied or marked, said with "Undo" (done.tsx), and what that took back. */
  const [deleted, setDeleted] = useState<Said | null>(null);
  const doneBox = useRef<HTMLElement>(null);
  const focusLater = useFocusLater();
  /** A task that was added or changed, and had no row after it. */
  const [lastUnseen, setUnseen] = useState<string | null>(null);
  /** Whether the chart has room for every column of the plan as it is. */
  const [wide, setWide] = useState(false);
  const line = useRef<HTMLParagraphElement>(null);
  const unseenLine = useRef<HTMLDivElement>(null);
  const narrow = useNarrow();
  // A task without a row takes no focus: what says so does.
  const [place] = useState(() => ({
    get current() {
      return unseenLine.current ?? line.current;
    },
  }));
  const focusRow = useFocusRow(state.tasks, place);
  const [at, setAt] = useState<DialogStart>();
  // The next dialog starts where it always does, whichever way this one went.
  useEffect(() => {
    if (task.value === null) setAt(undefined);
  }, [task.value]);
  /** The task the dialog is over, kept if it's deleted meanwhile: what was typed is still to be copied. */
  const last = useRef<Task | undefined>(undefined);

  const { plan } = state;
  const now = useMinute();
  const lost = state.phase === 'missing' || state.phase === 'gone';
  const own = plan?.settings.words ?? NO_WORDS;
  const unit = plan?.unit ?? 'day';
  const zone = plan?.time_zone ?? props.gantt.time_zone;
  const today = unit === 'time' ? now : props.gantt.today;
  // The same as long as they say the same: the chart's tasks are written anew with others.
  const t = useMemo(() => withWords(plain, tag, own), [plain, tag, own]);
  const words = useMemo<Words>(() => ({ t, tag, unit, zone, today }), [t, tag, unit, zone, today]);
  const look = useChosenView(views, plan, words);
  /** What the view shows of a plan as it is now, or was before a change. */
  const shownOf = (of: PlanState) => look.of({ tasks: of.tasks, settings: of.plan?.settings ?? NO_SETTINGS });
  const shown = shownOf(state);
  const focusTask = useFocusTask(place, shown.has);
  /** The same from the chart that the window has no room for any more, where nothing was done that could be said. */
  const [title] = useState(() => ({
    get current() {
      return document.querySelector<HTMLElement>('main h1');
    },
  }));
  const focusInList = useFocusTask(title, shown.has);
  const unseen = lastUnseen === null || shown.has(lastUnseen) ? undefined : state.byId.get(lastUnseen);

  /** What the reader's own change did to what a filter hides, once it's saved. */
  const told = (operations: readonly Operation[], tasks: readonly Task[], was: PlanState, now: PlanState) => {
    if (!was.plan || !now.plan) return;
    const [before, after] = [shownOf(was), shownOf(now)];
    if (after.rows === null) return;
    const touched = operations.flatMap((each) => ('id' in each ? (now.byId.get(each.id) ?? []) : []));
    const gone = touched.find(({ id }) => !after.has(id) && (!was.byId.has(id) || before.has(id)));
    setUnseen(gone?.id ?? null);
    if (parks(operations)) return; // one sentence says all that did (`saidOfParking`)
    const too = changedUnseen({ operations, tasks, was: was.byId, now: now.byId }, was.links, after);
    if (too) sayDeleted(t('app.gantt.view.hiddenToo', { name: too.task.name, count: too.count }));
  };
  const tell = useRef(told);
  tell.current = told;
  /** The store for what the reader does by hand: every change of theirs is looked at, wherever it was made. */
  const store = useMemo<PlanStore | null>(
    () =>
      plans &&
      Object.create(plans, {
        send: {
          value: async (operations: readonly Operation[], seen?: number) => {
            const was = plans.state;
            const result = await plans.send(operations, seen);
            if (result.ok) tell.current(operations, result.tasks, was, plans.state);
            return result;
          },
        },
      }),
    [plans],
  );
  /** What was typed and isn't saved, said until a cell is opened again. */
  const notSaved = useRef<string | null>(null);
  // What was done is said until something else is sent.
  useEffect(() => {
    if (!store) return;
    let sending = store.state.saving;
    return store.subscribe(() => {
      const begins = store.state.saving && !sending;
      sending = store.state.saving;
      if (!sending) return;
      setDeleted(null);
      setUnseen(null);
      // Said while more waited to be sent, it stays for that.
      if (begins) setSaid((now) => (now === notSaved.current ? now : null));
    });
  }, [store]);
  /** What the page says: one sentence at a time, the newest, whether it has an "Undo" or not; null: nothing more. */
  const say = (sentence: string | null) => {
    setSaid(sentence);
    setDeleted(null);
  };
  /** The same with "Undo", as long as that takes back just this. */
  const sayDeleted = (sentence: string | null) => {
    if (sentence === null || store?.state.saving) return say(sentence);
    setSaid(null);
    setDeleted({ text: sentence, undo: true });
  };

  const manages = plan?.own_role === 'manager';
  const edits = plan !== null && mayEdit(plan.own_role) && !plan.archived;

  const note = ({ code, params }: ChangeNote) => translator.t(code, params);

  const refusal = (result: NotSaved, kind: 'undo' | 'redo' | null): Refused | null => {
    if (!result.problem) return null;
    return {
      problem: result.problem,
      theirs: result.conflict?.tasks[0],
      skip: kind && result.stuck !== null ? { kind, change: result.stuck } : null,
    };
  };

  /** `beside`: with the button beside what was done, in whose place the answer is said: it may be all that is in sight. */
  const takeBack = async (kind: 'undo' | 'redo', skip?: string, beside = false) => {
    say(null);
    setUnseen(null);
    setRefused(null);
    const result: Result | undefined = await store?.[kind](skip);
    if (!result) return;
    if (!result.ok) setRefused(refusal(result, kind));
    else {
      const done = t(kind === 'undo' ? 'app.gantt.plan.undone' : 'app.gantt.plan.redone');
      const text = [done, ...result.notes.map(note)].join(' ');
      if (!beside || store?.state.saving) return say(text);
      setDeleted({ text, undo: false });
      focusLater(() => {
        if (document.activeElement === document.body) doneBox.current?.focus({ preventScroll: true });
      });
    }
  };

  /** Where the plan runs from is a change of its tasks' dates: it goes the way they do. */
  const changePlan = (operation: Operation, take: (late: Result) => boolean) =>
    sendOrKeep(store as PlanStore, [operation], (late) => {
      if (!take(late) && !late.ok) setRefused(refusal(late, null));
    });

  /** A write of the plan itself: `done` once it's there; what refuses it is said on the page. */
  const write = async (run: () => Promise<void>) => {
    say(null);
    setRefused(null);
    try {
      await run();
    } catch (error) {
      const { problem, handled } = problemOf(error);
      if (!handled) setRefused({ problem, skip: null });
      store?.load();
    }
  };

  const backWith = (sentence: string) => navigate(props.back, { replace: true, state: { said: sentence } });

  const archive = (archived: boolean) =>
    write(async () => {
      if (!plan) return;
      store?.put(
        await unwrap(
          products.PATCH(ONE_PLAN, {
            params: { path: { plan_id: plan.id }, header: { 'If-Match': `"${plan.version}"` } },
            body: { archived },
          }),
        ),
      );
      say(t(archived ? 'app.gantt.plan.archived' : 'app.gantt.plan.restored'));
    });

  const remove = () =>
    write(async () => {
      if (!plan) return;
      await unwrap(products.DELETE(ONE_PLAN, { params: { path: { plan_id: plan.id } } }));
      backWith(t('app.gantt.plan.deleted', { name: plan.name }));
    });

  const makes = props.gantt.can.make;
  /** A history has no tasks to paste among. */
  const pastes = edits && query.get('view') !== 'history';
  const menu = plan && (manages || makes || edits) && (
    <MenuButton
      look="icon"
      label={<MoreHorizOutlined fontSize="small" />}
      ariaLabel={t('app.gantt.plan.moreFor', { name: plan.name })}
    >
      {(close) => {
        const entry = (label: string, run: () => void) => (
          <MenuItem
            onClick={() => {
              close();
              run();
            }}
          >
            {label}
          </MenuItem>
        );
        const paste = pastes && <Box key="paste">{entry(t('app.gantt.paste.open'), () => clipboard.paste())}</Box>;
        const copies = makes && [
          manages && <Box key="template">{entry(t('app.gantt.template.save'), () => setMaking('template'))}</Box>,
          <Box key="copy">{entry(t('app.gantt.copy.plan'), () => setMaking('copy'))}</Box>,
        ];
        const periods = edits && <Box key="periods">{entry(t('gantt.periods'), () => setMarking(true))}</Box>;
        if (!manages) return [paste, periods, copies];
        return [
          paste,
          periods,
          <Box key="people">{entry(t('app.gantt.plan.people'), () => setPeople(true))}</Box>,
          <Box key="edit">{entry(t('app.gantt.plans.edit'), () => setEditing(true))}</Box>,
          // An archived plan takes no others; what "Edit" changes, all but where it runs from, it does.
          ...(plan.archived
            ? []
            : [<Box key="settings">{entry(t('app.gantt.settings.title'), () => setSettling(true))}</Box>]),
          copies,
          <Box key="archive">
            {entry(t(plan.archived ? 'app.gantt.plan.restore' : 'app.gantt.plan.archive'), () =>
              archive(!plan.archived),
            )}
          </Box>,
          <ConfirmEntry
            key="delete"
            label={t('app.gantt.plan.delete')}
            confirm={t('app.gantt.plan.deleteYes')}
            question={t('app.gantt.plan.deleteQuestion', { name: plan.name })}
            onConfirm={remove}
            close={close}
          />,
        ];
      }}
    </MenuButton>
  );

  useUndoKeys(
    edits
      ? (kind) => {
          if (kind === 'undo' ? state.canUndo : state.canRedo) takeBack(kind);
        }
      : null,
  );

  const beside = useMediaQuery<Theme>((theme) => theme.breakpoints.up('xl'), { noSsr: true });

  // A phone opens on the list, and the chart is a tap away.
  const first = narrow ? 'list' : 'chart';
  const asked = query.get('view');
  const view = asked === 'chart' || asked === 'list' || asked === 'history' ? asked : first;
  const there = task.value === null || task.value === 'new' ? undefined : state.byId.get(task.value);
  if (there) last.current = there;
  /** Whether the dialog of a new task is open: once it is, it stays when the reader may no longer add one. */
  const adding = useRef(false);
  adding.current = task.value === 'new' && (edits || adding.current);
  const opened = there ?? (last.current && last.current.id === task.value ? last.current : undefined);
  const openTask = (id: string, start?: DialogStart) => {
    setAt(start);
    task.open(id);
  };
  /** Asks what the copy of a task, or of a group with all that is in it, is to be called. */
  const copyTask = (id: string) => setCopying(state.byId.get(id) ?? null);
  const { menu: rowMenu, onMenu } = useRowMenu({
    store,
    state,
    words,
    edits,
    shownOf,
    onOpen: openTask,
    onAdd: (place) => openTask('new', { place }),
    onCopy: (ids) => clipboard.copyRows(ids),
    onPaste: (id) => clipboard.pasteAt(id),
    onDuplicate: copyTask,
    onActing: () => {
      say(null);
      setRefused(null);
    },
    onDone: sayDeleted,
    done: doneBox,
    onRefused: (result) => setRefused(refusal(result, null)),
  });
  const sayParked = (done: Parked) => {
    const sentence = saidOfParking(words, done, 1, shownOf);
    if (sentence !== null) sayDeleted(sentence);
  };
  const saying = useRef(sayParked);
  saying.current = sayParked;
  const dialogStore = useMemo(() => store && sayingParked(store, (done) => saying.current(done)), [store]);
  const parked = parkedTasks(state.tasks, state.byId);
  const turnTo = (next: string) => {
    const written = new URLSearchParams(query);
    written.delete('about');
    if (next === first) written.delete('view');
    else written.set('view', next);
    setQuery(written);
  };
  const filterButton = useRef<HTMLButtonElement>(null);
  const toFilter = useRef(false);
  useEffect(() => {
    // Coming from the history, it's there once that has gone.
    if (!toFilter.current || !filterButton.current) return;
    toFilter.current = false;
    filterButton.current.focus();
  });
  /** Filters the plan by them, where it shows its tasks, and leaves the focus where the filter itself does. */
  const showParked = () => {
    look.change({ filter: PARKED });
    if (view === 'history') turnTo(first);
    toFilter.current = true;
  };
  const waiting = plan ? withoutDate(state.tasks, state.byId).filter(({ id }) => shown.has(id)) : [];
  const unscheduled = waiting.length > 0 && (
    <Unscheduled
      words={words}
      tasks={waiting}
      onOpen={openTask}
      {...(edits && { onDate: (id: string) => openTask(id, { field: 'start' }) })}
    />
  );

  // Beside the chart in a wide window; over it in a smaller one, which has no width to spare, and no higher than a few
  // lines there. In the order they are seen in, for Tab too.
  const undated = unscheduled && (
    <Box
      key="undated"
      sx={{
        flex: 'none',
        width: { xl: '15rem' },
        maxHeight: { xs: '8rem', xl: 'none' },
        contain: { xl: 'size' }, // as high as the chart, however many there are
        overflowY: 'auto',
        px: 1,
        py: 0.5,
        borderColor: 'divider',
        borderStyle: 'solid',
        borderWidth: { xs: '0 0 1px', xl: '0 0 0 1px' },
      }}
    >
      {unscheduled}
    </Box>
  );

  // The chart of a whole plan leaves "End" out where it has no room for it.
  const roomless = view === 'chart' && !wide && look.standard;
  const columns = useMemo(
    () => (roomless ? look.columns.filter((key) => key !== 'end') : look.columns),
    [look.columns, roomless],
  );
  const clipboard = useCopyPaste({
    store,
    state,
    words,
    shown,
    columns,
    tasks: view !== 'history',
    onSaid: (sentence) => {
      setRefused(null);
      say(sentence);
    },
    onPasted: (sentence, id) => {
      sayDeleted(sentence);
      if (id) focusTask(id);
    },
    onRefused: (name, result) => {
      const refusedNow = refusal(result, null);
      if (refusedNow) setRefused({ ...refusedNow, ...(name !== undefined && { name }) });
    },
  });
  const whole = isWhole(look.now);
  const meanings = useMemo(
    () => look.colors.meaning(shown.rows ? state.tasks.filter(({ id }) => shown.has(id)) : state.tasks),
    [look.colors, shown, state.tasks],
  );
  const showAll = (
    <Button size="small" variant="text" onClick={look.showAll}>
      {t('app.gantt.view.showAll')}
    </Button>
  );
  const nothing = plan !== null && shown.rows?.length === 0 && state.tasks.length > 0 && (
    <Empty title={t('app.gantt.view.nothing')} action={showAll} />
  );
  /** Why the rows stand still, or aren't all there. */
  const fixed = whole ? null : t('app.gantt.view.fixed');
  const why = fixed && edits && view === 'chart' && !narrow ? fixed : shown.filtered && t('app.gantt.view.filtered');
  const legend = <Legend label={t('app.gantt.view.legend')} meanings={meanings} framed={view === 'chart'} />;
  /** The list has a status with its color in a column of its own. */
  const statusSaysIt = look.now.colorBy === 'status' && columns.includes('status');
  const inside = opened?.group ? hiddenIn([opened.id], state.byId, shown) : 0;

  const pages = (
    <ToggleButtonGroup
      exclusive
      aria-label={t('app.gantt.plan.view')}
      value={view}
      onChange={(_, next) => next !== null && turnTo(next)}
    >
      <ToggleButton value="chart">{t('app.gantt.plan.chart')}</ToggleButton>
      <ToggleButton value="list">{t('app.gantt.plan.list')}</ToggleButton>
      <ToggleButton value="history">{t('app.gantt.plan.history')}</ToggleButton>
    </ToggleButtonGroup>
  );

  const done = deleted && (
    <Done
      ref={doneBox}
      words={words}
      state={state}
      edits={edits}
      said={deleted}
      onUndo={() => takeBack('undo', undefined, true)}
    />
  );

  return (
    <Page
      plan
      back={{ to: props.back, label: t('app.gantt.plan.back') }}
      title={plan?.name ?? props.title}
      {...(plan && { color: plan.color })}
      subtitle={
        plan && (
          <Facts
            words={words}
            saving={state.saving && !state.offline && t('app.gantt.plan.saving')}
            facts={[
              planDates(words, plan),
              t('app.gantt.task.done', { progress: percent(words, plan.progress) }),
              ...(plan.access === 'restricted' ? [t('app.gantt.plans.restricted')] : []),
              ...settingsTotals(words, plan.settings, plan.totals),
            ].filter(Boolean)}
            leads={
              parked.length > 0
                ? { label: t('app.gantt.parked.count', { count: parked.length }), run: showParked }
                : undefined
            }
          />
        )
      }
      actions={edits ? <AddButton {...task.link('new')}>{t('app.gantt.task.add')}</AddButton> : undefined}
    >
      <Loaded
        // With a view chosen, not the whole plan first and then what that one shows of it.
        loading={state.phase === 'loading' || (views.phase === 'loading' && views.kept.view !== null)}
        problem={state.phase === 'failed' ? state.problem : null}
        reload={() => store?.load()}
      >
        {lost && <Empty title={t(state.phase === 'gone' ? 'app.gantt.plan.gone' : 'app.gantt.plan.missing')} />}
        {plan && store && (
          <>
            {/* One bar for all three, at one place: its buttons stay under the pointer, and keep the keyboard. */}
            <Card
              sx={{
                display: 'flex',
                flexDirection: 'column',
                ...(view === 'chart'
                  ? { flex: '1 0 auto' }
                  : // A list and a history have frames of their own: no empty one over them.
                    {
                      borderColor: 'transparent',
                      backgroundColor: 'transparent',
                      '@media (forced-colors: active)': { borderColor: 'Canvas' },
                    }),
              }}
            >
              <Bar sx={{ ...ONE_LINE, ...(view !== 'chart' && { borderBottom: 0 }) }}>
                <Box ref={setBar} sx={{ display: 'contents' }} />
                {view !== 'history' && (
                  <ViewTools
                    words={words}
                    views={views}
                    view={look}
                    settings={plan.settings}
                    found={shown.found}
                    shown={columns}
                    edits={edits}
                    chart={view === 'chart'}
                    filterButton={filterButton}
                    onSaid={(sentence) => {
                      setRefused(null);
                      say(sentence);
                    }}
                    onRefused={(name, error) => {
                      const { problem, handled } = problemOf(error);
                      if (!handled) setRefused({ problem, skip: null, view: name });
                    }}
                  />
                )}
                <Box
                  sx={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: { xs: 0.5, sm: 1 },
                    ml: 'auto',
                    // On a phone they have one line too, in German as well. Twice the class: the bar's own rule for its
                    // buttons may come after this one, since the bar looks otherwise over the chart than over the list.
                    '&& .MuiToggleButton-root': {
                      px: { xs: 0.625, sm: 1.5 },
                      fontSize: { xs: '0.8125rem', sm: '0.875rem' },
                      [`@media ${NARROWEST}`]: { px: 0.375, fontSize: '0.75rem' },
                      [CLOSE]: { px: 0.875 },
                    },
                    [CLOSE]: { gap: 0.5, '& .MuiIconButton-root': { width: 32, px: 0 } },
                    // The narrowest: as high as on the others, and closer.
                    [`@media ${NARROWEST}`]: { gap: '3px', '& .MuiIconButton-root': { width: 36, px: 0 } },
                  }}
                >
                  {pages}
                  {edits && (
                    <>
                      <BarIcon
                        label={t('app.gantt.plan.undo')}
                        disabled={!state.canUndo}
                        onClick={() => takeBack('undo')}
                      >
                        <UndoOutlined fontSize="small" />
                      </BarIcon>
                      <BarIcon
                        label={t('app.gantt.plan.redo')}
                        disabled={!state.canRedo}
                        onClick={() => takeBack('redo')}
                      >
                        <RedoOutlined fontSize="small" />
                      </BarIcon>
                    </>
                  )}
                  {menu}
                </Box>
              </Bar>
              {/* Under the bar, which stays where it is as they come and go. */}
              <Box sx={view === 'chart' ? { px: 1, '&:has(> :not(:empty))': { pt: 1 } } : { pt: 1 }}>
                <StatusLine ref={line}>{said}</StatusLine>
                {view === 'chart' && done && <Box sx={{ mb: 1.5 }}>{done}</Box>}
                <Box sx={{ display: 'grid', gap: 1.5, mb: 1.5, '&:empty': { display: 'none' } }}>
                  {unseen && view !== 'history' && (
                    <Notice kind="info" role="status" ref={unseenLine} tabIndex={-1} action={showAll}>
                      {t(shown.grouped && unseen.group ? 'app.gantt.view.unseen.grouped' : 'app.gantt.view.unseen', {
                        name: unseen.name,
                      })}
                    </Notice>
                  )}
                  {look.gone && (
                    <Notice
                      kind="info"
                      role="status"
                      action={
                        look.gone.bringBack && (
                          <Button size="small" variant="text" onClick={look.gone.bringBack}>
                            {t('app.gantt.view.bringBack')}
                          </Button>
                        )
                      }
                    >
                      {t(look.gone.bringBack ? 'app.gantt.view.gone.kept' : 'app.gantt.view.gone')}
                    </Notice>
                  )}
                  {views.phase === 'failed' && (
                    <Notice
                      kind="warning"
                      role="status"
                      action={
                        <Button size="small" variant="text" onClick={views.read}>
                          {t('app.retry')}
                        </Button>
                      }
                    >
                      {t(views.unread ? 'app.gantt.view.unread' : 'app.gantt.view.unread.all')}
                    </Notice>
                  )}
                  {look.dropped && view !== 'history' && (
                    <Notice
                      kind="info"
                      role="status"
                      action={
                        <Button size="small" variant="text" onClick={look.dropped.bringBack}>
                          {t('app.gantt.view.bringBack')}
                        </Button>
                      }
                    >
                      {t('app.gantt.view.dropped', { name: look.dropped.name ?? t('app.gantt.view.all') })}
                    </Notice>
                  )}
                  {plan.archived && <Notice kind="info">{t('app.gantt.plan.archivedNote')}</Notice>}
                  {state.offline && (
                    <Notice kind="warning" role="status">
                      {t(state.saving ? 'app.gantt.plan.unsent' : 'app.gantt.plan.offline')}
                    </Notice>
                  )}
                  {refused && (
                    <Notice
                      kind="error"
                      action={
                        refused.skip && (
                          <Button
                            size="small"
                            variant="text"
                            onClick={() => refused.skip && takeBack(refused.skip.kind, refused.skip.change)}
                          >
                            {t('app.gantt.plan.skip')}
                          </Button>
                        )
                      }
                    >
                      {refused.view !== undefined
                        ? t('app.gantt.view.saveFailed', {
                            name: refused.view,
                            problem: translator.formatProblem(refused.problem),
                          })
                        : refused.name === undefined
                          ? translator.formatProblem(refused.problem)
                          : t('app.gantt.dialog.lateRefused', {
                              name: refused.name,
                              problem: translator.formatProblem(refused.problem),
                            })}
                      {refused.theirs && ` ${taskNow(words, refused.theirs)}`}
                    </Notice>
                  )}
                </Box>
              </Box>
              {why && view !== 'history' && !nothing && (
                <Box
                  sx={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    columnGap: 1,
                    px: view === 'chart' ? 1.5 : 0.25,
                    py: 0.25,
                    color: 'text.secondary',
                    fontSize: '0.875rem',
                    // On a line of its own the button's words begin where the sentence does.
                    '& > button': { ml: { xs: -1.25, sm: 0 } },
                    ...(view === 'chart' && { borderBottom: 1, borderColor: 'divider' }),
                  }}
                >
                  <span>{why}</span>
                  {showAll}
                </Box>
              )}
              {view === 'chart' && (
                <Box
                  sx={{ display: 'flex', flexDirection: { xs: 'column', xl: 'row' }, flex: '1 0 auto', minHeight: 0 }}
                >
                  {!beside && undated}
                  <ChartView
                    key={plan.id}
                    store={store}
                    state={state}
                    words={words}
                    view={look}
                    columns={columns}
                    nothing={nothing}
                    onRoom={setWide}
                    edits={edits}
                    bar={bar}
                    onOpen={openTask}
                    onUndo={() => takeBack('undo')}
                    onMenu={onMenu}
                    onRefused={(result) => setRefused(refusal(result, null))}
                    onLost={(sentence) => {
                      notSaved.current = sentence;
                      say(sentence);
                    }}
                    onTyping={() => setSaid((now) => (now === notSaved.current ? null : now))}
                    onGone={(id) => focusInList(id ?? '')}
                    onDeleted={sayDeleted}
                    onActing={() => {
                      say(null);
                      setRefused(null);
                    }}
                  />
                  {beside && undated}
                </Box>
              )}
              {view === 'chart' && legend}
            </Card>
            {view === 'list' && (
              <UnderDone sentence={done}>
                {narrow && unscheduled && <Box sx={{ mb: 1.5 }}>{unscheduled}</Box>}
                <PeriodsLine
                  words={words}
                  periods={state.periods}
                  onEdit={edits ? () => setMarking(true) : undefined}
                />
                {nothing || (
                  <TaskList
                    words={words}
                    tasks={state.tasks}
                    rows={shown.rows}
                    shown={columns}
                    named={look.now.columns.length > 0}
                    color={meanings.length === 0 || statusSaysIt ? undefined : look.colors.of}
                    byId={state.byId}
                    links={state.links}
                    settings={plan.settings}
                    onOpen={openTask}
                    onMenu={onMenu}
                  />
                )}
                {legend}
              </UnderDone>
            )}
            {view === 'history' && (
              <UnderDone sentence={done}>
                <History
                  planId={plan.id}
                  words={words}
                  tasks={state.tasks}
                  revision={state.revision}
                  about={query.get('about')}
                  onAbout={(id) => {
                    const written = new URLSearchParams(query);
                    if (id) written.set('about', id);
                    else written.delete('about');
                    setQuery(written);
                  }}
                />
              </UnderDone>
            )}
            {task.value !== null && (task.value === 'new' ? adding.current : opened) && (
              <HiddenInside value={inside}>
                <TaskDialog
                  key={task.value}
                  store={dialogStore ?? store}
                  state={state}
                  words={words}
                  edits={edits}
                  fixed={fixed}
                  task={opened}
                  at={at}
                  onSaved={at?.place ? focusTask : focusRow}
                  onDeleted={sayDeleted}
                  onCopy={(id) => {
                    copyTask(id);
                    task.close();
                  }}
                  onClose={task.close}
                  onLate={(name, result) => {
                    const refusedNow = refusal(result, null);
                    if (refusedNow) setRefused({ ...refusedNow, name });
                  }}
                />
              </HiddenInside>
            )}
            {/* In the place of the task's own, which closes first: two at once would fight for the focus. */}
            {copying && task.value === null && edits && (
              <CopyTaskDialog
                store={store}
                words={words}
                task={copying}
                onCopied={(sentence, id) => {
                  sayDeleted(sentence);
                  if (id) focusTask(id);
                }}
                onClose={() => setCopying(null)}
                onLate={(name, result) => {
                  const refusedNow = refusal(result, null);
                  if (refusedNow) setRefused({ ...refusedNow, name });
                }}
              />
            )}
            {clipboard.dialog}
            {making === 'template' && manages && (
              <SaveTemplateDialog
                store={store}
                plan={plan}
                words={words}
                onSaved={say}
                onClose={() => setMaking(null)}
              />
            )}
            {making === 'copy' && (
              <CopyPlanDialog
                store={store}
                plan={plan}
                words={words}
                hrefOf={(id) => `${props.back}?plan=${encodeURIComponent(id)}`}
                onClose={() => setMaking(null)}
              />
            )}
            {editing && manages && (
              <PlanDialog
                gantt={props.gantt}
                plan={plan}
                onClose={() => setEditing(false)}
                onRefused={() => store.load()}
                onPlan={changePlan}
                onSaved={(sentence, saved) => {
                  say(sentence);
                  if (saved) store.put(saved);
                }}
              />
            )}
            {settling && manages && (
              <PlanSettingsDialog
                store={store}
                plan={plan}
                revision={state.revision}
                words={words}
                onClose={() => setSettling(false)}
                onSaved={say}
                onLate={(name, result) => {
                  const refusedNow = refusal(result, null);
                  if (refusedNow) setRefused({ ...refusedNow, name });
                }}
              />
            )}
            {rowMenu}
            {/* Only who may change them opens it; it stays when they no longer may, with what was typed. */}
            {marking && (
              <PeriodsDialog
                store={store}
                state={state}
                words={words}
                edits={edits}
                onClose={() => setMarking(false)}
                onSaid={({ text, undo }) => (undo ? sayDeleted(text) : say(text))}
                onLate={(name, result) => {
                  const refusedNow = refusal(result, null);
                  if (refusedNow) setRefused({ ...refusedNow, name });
                }}
              />
            )}
            {people && manages && (
              <MembersDialog
                plan={plan}
                me={props.gantt.user_id}
                onClose={() => setPeople(false)}
                onChanged={() => store.load()}
                onLeft={() => backWith(t('app.gantt.people.left', { name: plan.name }))}
              />
            )}
          </>
        )}
      </Loaded>
    </Page>
  );
}
