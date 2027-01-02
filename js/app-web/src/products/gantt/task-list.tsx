/**
 * A plan's tasks as a table, which is also what a phone shows (M12 spec §5.1): each group before what is in it, with
 * dates, duration, progress and status, what there is to note said in words beside its color, and the plan's own
 * fields. A task's name opens it. On a phone a task is two lines: its name, then the rest without labels, but for the
 * plan's own fields, which say what they are. A long plan shows the first 200 at first. With a view it has that one's
 * rows, headings and columns: a group that is only there for what is in it is greyed.
 */
import KeyboardArrowDownOutlined from '@mui/icons-material/KeyboardArrowDownOutlined';
import KeyboardArrowRightOutlined from '@mui/icons-material/KeyboardArrowRightOutlined';
import MoreHorizOutlined from '@mui/icons-material/MoreHorizOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import { type MouseEvent, type PointerEvent, type Ref, useRef, useState } from 'react';
import { AdminList, type Column } from '../../admin/list';
import { useNarrow } from '../../shell/narrow';
import { Coloured, Swatch } from '../../ui/coloured';
import { CLOSER } from '../../ui/table';
import { Tag } from '../../ui/tag';
import type { Settings, Task, TaskLink } from './data';
import type { MenuAsked } from './row-menu';
import type { Key, Row } from './rows';
import { columnLabel } from './view-words';
import { duration, isParked, late, ownText, percent, taskDates, totalOf, type Words, when } from './words';

/** From this depth on, a task stands no further in. */
const DEEPEST = 6;

/** As many as are drawn at once. */
const STEP = 200;

/** The least width of ours: less where the list is narrower (`cqi`), so that they all fit beside the navigation. */
const ROOM = { name: 'min(14rem, 23cqi)', dates: 'min(8.5rem, 16cqi)', status: 'min(7rem, 11cqi)' };

/** The least width of an own field's cells, by its type: with many fields the table scrolls, and words stay whole. */
const OWN_ROOM: Readonly<Record<string, string>> = { date: '6.5rem', text: '7rem', select: '6rem' };

/**
 * A phone's two lines: the name across, then the other cells in a row, without their labels. A row's menu is at the
 * name's end.
 */
const ROW = '& table tbody tr[data-row]';
const TWO_LINES = {
  [`${ROW} td div`]: { minWidth: 0 },
  [ROW]: { position: 'relative', display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 1.5 },
  [`${ROW} > :first-of-type`]: { flexBasis: '100%' },
  [`${ROW} > td[data-label]`]: { display: 'block', width: 'auto', minWidth: 0, p: 0, border: 0 },
  [`${ROW} > td[data-label]:not([data-actions])::before`]: { display: 'none' },
  [`${ROW} > td[data-none]`]: { display: 'none' },
  [`${ROW}:has(> td[data-actions]) > :first-of-type`]: { paddingRight: '44px' },
  [`${ROW} > td[data-actions]`]: { position: 'absolute', top: 12, right: 4 },
} as const;

/** The last column has one small button: beside the navigation, in German, each pixel counts. */
const NARROW_MENU = { '& thead th:last-of-type, & tbody td[data-actions]': { pl: 0, pr: 0.5 } } as const;

export function TaskList(props: {
  words: Words;
  tasks: readonly Task[];
  /** What a view shows of them; null: all, in the plan's own order. */
  rows: readonly Row[] | null;
  /** The columns of the chart's table: a task's dates are one here, and so is what is marked. */
  shown: readonly Key[];
  /** Whether a view names them: the plan as it is has the marks besides. */
  named: boolean;
  /** What a task's bar is colored by, where nothing else in its row says it. */
  color: ((task: Task) => string | null) | undefined;
  byId: ReadonlyMap<string, Task>;
  links: readonly TaskLink[];
  settings: Settings;
  onOpen(id: string): void;
  /** Opens a row's menu; whether there is one. */
  onMenu?: ((asked: MenuAsked) => boolean) | undefined;
  ref?: Ref<HTMLDivElement>;
}) {
  const { words, byId, settings, onOpen, onMenu, color } = props;
  const { t } = words;
  const narrow = useNarrow();
  const [shown, setShown] = useState(STEP);
  /** The headings that the reader folded. */
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const grouped = props.rows?.some((row) => row.kind === 'heading') ?? false;
  const dimmed = new Set((props.rows ?? []).flatMap((row) => (row.kind === 'task' && row.dimmed ? [row.task.id] : [])));
  // As on the chart: said of the task the link leads to.
  const broken = new Set(props.links.filter((link) => link.broken).map((link) => link.target_id));
  const depth = (task: Task): number => {
    let deep = 0;
    for (let at = task.parent_id; at !== null && deep < DEEPEST; at = byId.get(at)?.parent_id ?? null) deep += 1;
    return deep;
  };
  const all: Column<Task>[] = [
    {
      key: 'name',
      label: t('app.gantt.task.name'),
      room: ROOM.name,
      cell: (task: Task) => {
        const group = task.parent_id === null ? undefined : byId.get(task.parent_id);
        return (
          <Box
            component="span"
            sx={{
              display: 'inline-block',
              paddingInlineStart: grouped ? 0 : depth(task) * 2,
              fontWeight: task.group ? 700 : 500,
              ...(dimmed.has(task.id) && { color: 'text.secondary' }),
            }}
          >
            {color && !task.group && (
              <Box component="span" sx={{ display: 'inline-flex', marginInlineEnd: 1, verticalAlign: '-2px' }}>
                <Swatch color={color(task) ?? 'transparent'} />
              </Box>
            )}
            <Button
              variant="text"
              aria-haspopup="dialog"
              onClick={() => onOpen(task.id)}
              sx={{
                p: 0,
                minWidth: 0,
                minHeight: 0,
                textAlign: 'start',
                // A long name takes a second line: on one it pushed the other columns out of sight.
                whiteSpace: 'normal',
                color: 'inherit',
                font: 'inherit',
              }}
            >
              {task.name}
            </Button>
            {group && <span className="visually-hidden"> {t('app.gantt.task.in', { name: group.name })}</span>}
          </Box>
        );
      },
    },
    { key: 'dates', label: t('app.gantt.plans.dates'), room: ROOM.dates, cell: (task: Task) => taskDates(words, task) },
    {
      key: 'duration',
      label: t('app.gantt.task.duration'),
      // "9 days" on one line beside a long name.
      room: '3.5rem',
      cell: (task: Task) => (task.milestone ? t('app.gantt.task.milestone') : duration(words, task.duration)),
    },
    ...(['deadline', 'slack', 'milestone'] as const).map((key) => ({
      key,
      label: columnLabel(t, key, settings.fields),
      cell: (task: Task) => {
        if (key === 'milestone') return task.milestone ? t('app.gantt.value.yes') : '';
        const value = task[key];
        if (value === null) return '';
        const text = typeof value === 'number' ? duration(words, value) : when(words, value);
        return narrow ? `${columnLabel(t, key, settings.fields)}: ${text}` : text;
      },
    })),
    { key: 'progress', label: t('app.gantt.plans.progress'), cell: (task: Task) => percent(words, task.progress) },
    {
      key: 'status',
      label: t('app.gantt.dialog.status'),
      room: ROOM.status,
      cell: (task: Task) => {
        const status = task.group ? undefined : settings.statuses.find((each) => each.key === task.status);
        return status && <Coloured color={status.color}>{status.name}</Coloured>;
      },
    },
    {
      key: 'marks',
      label: t('app.gantt.task.marks'),
      cell: (task: Task) => {
        const marks = [
          task.critical && ('error' as const),
          late(words, task) && ('warning' as const),
          broken.has(task.id) && ('warning' as const),
          isParked(task, byId) && ('default' as const),
        ];
        const names = ['app.gantt.task.critical', 'app.gantt.task.late', 'gantt.broken', 'app.gantt.task.parked'];
        return marks.flatMap((tone, n) =>
          tone
            ? [
                <Box component="span" key={names[n]} sx={{ marginInlineEnd: 0.5 }}>
                  {marks.slice(0, n).some(Boolean) && <span className="visually-hidden">, </span>}
                  <Tag {...(tone !== 'default' && { tone })}>{t(names[n] ?? '')}</Tag>
                </Box>,
              ]
            : [],
        );
      },
    },
    ...settings.fields.map((field) => ({
      key: `field:${field.key}`,
      label: field.label,
      ...(OWN_ROOM[field.type] && { room: OWN_ROOM[field.type] }),
      cell: (task: Task) => {
        // Of a group, what its tasks' numbers come to.
        const total = task.group && field.type === 'number';
        const value = total ? totalOf(settings, field.key, task.totals) : task.fields[field.key];
        const text = ownText(words, field, value);
        return narrow && text ? `${field.label}: ${text}` : text;
      },
    })),
  ];

  // Each where the view has it, the name first: the row is read by it.
  const place = (key: Key) =>
    key === 'start' || key === 'end'
      ? 'dates'
      : key === 'critical' || key === 'late' || key === 'parked'
        ? 'marks'
        : key;
  const wanted = ['name', ...props.shown.map(place)];
  if (!props.named) wanted.splice(wanted.indexOf('status') + 1, 0, 'marks');
  const columns = [...new Set(wanted)].flatMap((key) => all.find((column) => column.key === key) ?? []);

  let under: string | null = null;
  const rows: readonly Row[] =
    props.rows?.filter((row) => {
      if (row.kind === 'heading') under = row.key;
      return row.kind === 'heading' || under === null || !folded.has(under);
    }) ?? props.tasks.map((task) => ({ kind: 'task', task, dimmed: false, depth: 0 }));
  const taskOf = (row: Row): Task => (row as Extract<Row, { kind: 'task' }>).task as Task;
  const headingOf = (row: Row) => {
    if (row.kind === 'task') return undefined;
    const closed = folded.has(row.key);
    const Sign = closed ? KeyboardArrowRightOutlined : KeyboardArrowDownOutlined;
    return (
      <Button
        variant="text"
        aria-expanded={!closed}
        startIcon={<Sign />}
        onClick={() => {
          const next = new Set(folded);
          if (!next.delete(row.key)) next.add(row.key);
          setFolded(next);
        }}
        sx={{ p: 0, minHeight: 0, color: 'inherit', fontWeight: 700, textAlign: 'start' }}
      >
        {t('app.gantt.view.heading.count', { name: row.label, count: row.count })}
      </Button>
    );
  };

  const more = (task: Task) => (
    <IconButton
      size="small"
      color="inherit"
      aria-label={t('app.gantt.plan.moreFor', { name: task.name })}
      aria-haspopup="menu"
      onClick={({ currentTarget }) => {
        currentTarget.focus(); // in Safari a press alone doesn't
        const { left, bottom } = currentTarget.getBoundingClientRect();
        onMenu?.({ id: task.id, ids: [task.id], x: left, y: bottom });
      }}
      sx={{ my: -0.5, color: 'text.secondary' }}
    >
      <MoreHorizOutlined fontSize="small" />
    </IconButton>
  );
  /** Whether the press was on a text that was selected before it: a Mac selects the word under it by itself. */
  const onText = useRef(false);
  const pressed = ({ target }: PointerEvent) => {
    const selection = window.getSelection();
    onText.current = !!selection && !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(target as Node);
  };
  const askedFor = (event: MouseEvent) => {
    const text = onText.current;
    onText.current = false; // over with this request: the next may come from a key
    // The browser's menu is for that text: "Copy", "Look up".
    if (text) return;
    const id = (event.target as Element).closest<HTMLElement>('tr[data-row]')?.dataset.row;
    if (id && onMenu?.({ id, ids: [id], x: event.clientX, y: event.clientY })) event.preventDefault();
  };

  return (
    <Box
      ref={props.ref}
      onPointerDownCapture={pressed}
      onContextMenu={askedFor}
      sx={narrow ? TWO_LINES : onMenu ? { ...CLOSER, ...NARROW_MENU } : CLOSER}
    >
      <AdminList
        rows={rows.slice(0, shown)}
        rowKey={(row) => (row.kind === 'heading' ? `heading:${row.key}` : row.task.id)}
        heading={headingOf}
        columns={columns.map((column) => ({ ...column, cell: (row: Row) => column.cell(taskOf(row)) }))}
        {...(onMenu && { actions: (row: Row) => more(taskOf(row)) })}
        caption={t('app.gantt.task.caption')}
        empty={t('app.gantt.task.none')}
      />
      {rows.length > shown && (
        <Button sx={{ mt: 1 }} onClick={() => setShown(shown + STEP)}>
          {t('app.gantt.task.more')}
        </Button>
      )}
    </Box>
  );
}
