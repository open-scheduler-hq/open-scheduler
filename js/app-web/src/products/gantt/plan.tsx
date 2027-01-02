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
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { ConfirmEntry } from '../../admin/list';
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
import { ChartView, useUndoKeys } from './chart';
import { type ChangeNote, type GanttOut, mayEdit, ONE_PLAN, type Operation, type Task } from './data';
import { History } from './history';
import { MembersDialog } from './members';
import { PlanDialog } from './plan-form';
import type { NotSaved, PlanStore, Result } from './plan-store';
import { type DialogStart, forForm, sendOrKeep, TaskDialog, taskNow } from './task-dialog';
import { TaskList } from './task-list';
import { Unscheduled, withoutDate } from './unscheduled';
import { usePlan } from './use-plan';
import { percent, planDates, type Words } from './words';

/** What wasn't taken: why, the task somebody else changed, and the change an undo or a redo may leave out. */
interface Refused {
  problem: Problem;
  theirs?: Task | undefined;
  skip: { kind: 'undo' | 'redo'; change: string } | null;
  /** The task whose dialog had let go of the change. */
  name?: string;
}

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
  const { t, tag, translator } = useI18n();
  const { products } = useClients();
  const navigate = useNavigate();
  const { store, state } = usePlan(props.gantt.workspace_id, props.planId);
  const [query, setQuery] = usePageQuery();
  const task = useQueryDialog('task');
  const [editing, setEditing] = useState(false);
  const [people, setPeople] = useState(false);
  /** Where the chart puts its tools. */
  const [bar, setBar] = useState<HTMLElement | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);
  /** What was deleted, said with "Undo". */
  const [deleted, setDeleted] = useState<string | null>(null);
  const line = useRef<HTMLParagraphElement>(null);
  const narrow = useNarrow();
  const focusRow = useFocusRow(state.tasks, line);
  const [at, setAt] = useState<DialogStart>();
  /** The task the dialog is over, kept if it's deleted meanwhile: what was typed is still to be copied. */
  const last = useRef<Task | undefined>(undefined);

  const { plan } = state;
  const now = useMinute();
  const lost = state.phase === 'missing' || state.phase === 'gone';
  const words: Words = {
    t,
    tag,
    unit: plan?.unit ?? 'day',
    zone: plan?.time_zone ?? props.gantt.time_zone,
    today: plan?.unit === 'time' ? now : props.gantt.today,
  };
  // "Undo" beside what was deleted takes back the last change: it goes as soon as something else is sent.
  useEffect(
    () =>
      store?.subscribe(() => {
        if (store.state.saving) setDeleted(null);
      }),
    [store],
  );
  const sayDeleted = (sentence: string | null) => {
    if (sentence !== null && store?.state.saving) setSaid(sentence);
    else setDeleted(sentence);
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

  const takeBack = async (kind: 'undo' | 'redo', skip?: string) => {
    setSaid(null);
    setDeleted(null);
    setRefused(null);
    const result: Result | undefined = await store?.[kind](skip);
    if (!result) return;
    if (!result.ok) setRefused(refusal(result, kind));
    else {
      const done = t(kind === 'undo' ? 'app.gantt.plan.undone' : 'app.gantt.plan.redone');
      setSaid([done, ...result.notes.map(note)].join(' '));
    }
  };

  /** Where the plan runs from is a change of its tasks' dates: it goes the way they do. */
  const changePlan = async (operation: Operation) => {
    const result = await sendOrKeep(store as PlanStore, [operation], (late) => {
      if (!late.ok) setRefused(refusal(late, null));
    });
    if (result === 'kept' || result.ok) return;
    const refusedForm = forForm(result, (_, field) => field);
    if (refusedForm) throw refusedForm;
  };

  /** A write of the plan itself: `done` once it's there; what refuses it is said on the page. */
  const write = async (run: () => Promise<void>) => {
    setSaid(null);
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
      setSaid(t(archived ? 'app.gantt.plan.archived' : 'app.gantt.plan.restored'));
    });

  const remove = () =>
    write(async () => {
      if (!plan) return;
      await unwrap(products.DELETE(ONE_PLAN, { params: { path: { plan_id: plan.id } } }));
      backWith(t('app.gantt.plan.deleted', { name: plan.name }));
    });

  const menu = manages && (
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
        return [
          <Box key="people">{entry(t('app.gantt.plan.people'), () => setPeople(true))}</Box>,
          <Box key="edit">{entry(t('app.gantt.plans.edit'), () => setEditing(true))}</Box>,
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
  const opened = there ?? (last.current && last.current.id === task.value ? last.current : undefined);
  const openTask = (id: string, start?: DialogStart) => {
    setAt(start);
    task.open(id);
  };
  const waiting = plan ? withoutDate(state.tasks, state.byId) : [];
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

  const views = (
    <ToggleButtonGroup
      exclusive
      aria-label={t('app.gantt.plan.view')}
      value={view}
      onChange={(_, next) => {
        if (next === null) return;
        const written = new URLSearchParams(query);
        written.delete('about');
        if (next === first) written.delete('view');
        else written.set('view', next);
        setQuery(written);
      }}
    >
      <ToggleButton value="chart">{t('app.gantt.plan.chart')}</ToggleButton>
      <ToggleButton value="list">{t('app.gantt.plan.list')}</ToggleButton>
      <ToggleButton value="history">{t('app.gantt.plan.history')}</ToggleButton>
    </ToggleButtonGroup>
  );

  return (
    <Page
      plan
      back={{ to: props.back, label: t('app.gantt.plan.back') }}
      title={plan?.name ?? props.title}
      {...(plan && { color: plan.color })}
      subtitle={
        plan &&
        [
          planDates(words, plan),
          t('app.gantt.task.done', { progress: percent(words, plan.progress) }),
          plan.access === 'restricted' && t('app.gantt.plans.restricted'),
          state.saving && !state.offline && t('app.gantt.plan.saving'),
        ]
          .filter(Boolean)
          .join(' · ')
      }
      actions={edits ? <AddButton {...task.link('new')}>{t('app.gantt.task.add')}</AddButton> : undefined}
    >
      <Loaded
        loading={state.phase === 'loading'}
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
              <Bar sx={{ ...(view !== 'chart' && { borderBottom: 0 }) }}>
                <Box ref={setBar} sx={{ display: 'contents' }} />
                <Box
                  sx={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: { xs: 0.5, sm: 1 },
                    ml: 'auto',
                    // On a phone they have one line too, in German as well.
                    '& .MuiToggleButton-root': {
                      px: { xs: 0.625, sm: 1.5 },
                      fontSize: { xs: '0.8125rem', sm: '0.875rem' },
                    },
                  }}
                >
                  {views}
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
                {deleted && (
                  <Box sx={{ mb: 1.5 }}>
                    <Notice
                      kind="info"
                      role="status"
                      action={
                        <Button size="small" variant="text" onClick={() => takeBack('undo')}>
                          {t('app.gantt.plan.undo')}
                        </Button>
                      }
                    >
                      {deleted}
                    </Notice>
                  </Box>
                )}
                <Box sx={{ display: 'grid', gap: 1.5, mb: 1.5, '&:empty': { display: 'none' } }}>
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
                      {refused.name === undefined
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
                    edits={edits}
                    bar={bar}
                    onOpen={openTask}
                    onUndo={() => takeBack('undo')}
                    onRefused={(result) => setRefused(refusal(result, null))}
                    onDeleted={sayDeleted}
                    onActing={() => {
                      setSaid(null);
                      setRefused(null);
                    }}
                  />
                  {beside && undated}
                </Box>
              )}
            </Card>
            {view === 'list' && (
              <>
                {narrow && unscheduled && <Box sx={{ mb: 1.5 }}>{unscheduled}</Box>}
                <TaskList words={words} tasks={state.tasks} byId={state.byId} links={state.links} onOpen={openTask} />
              </>
            )}
            {view === 'history' && (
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
            )}
            {task.value !== null && (task.value === 'new' ? edits : opened) && (
              <TaskDialog
                key={task.value}
                store={store}
                state={state}
                words={words}
                edits={edits}
                task={opened}
                at={at}
                onSaved={focusRow}
                onDeleted={sayDeleted}
                onClose={task.close}
                onLate={(name, result) => {
                  const refusedNow = refusal(result, null);
                  if (refusedNow) setRefused({ ...refusedNow, name });
                }}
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
                  setSaid(sentence);
                  if (saved) store.put(saved);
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
