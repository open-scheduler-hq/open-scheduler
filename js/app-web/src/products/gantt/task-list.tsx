/**
 * A plan's tasks as a table, which is also what a phone shows (M12 spec §5.1): each group before what is in it, with
 * dates, duration and progress, and what there is to note said in words beside its color. A task's name opens it. On a
 * phone a task is two lines: its name, then the rest without labels. A long plan shows the first 200 at first.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { type Ref, useState } from 'react';
import { AdminList } from '../../admin/list';
import { useNarrow } from '../../shell/narrow';
import { Tag } from '../../ui/tag';
import type { Task, TaskLink } from './data';
import { duration, isParked, late, percent, taskDates, type Words } from './words';

/** From this depth on, a task stands no further in. */
const DEEPEST = 6;

/** As many as are drawn at once. */
const STEP = 200;

/** A phone's two lines: the name across, then the other cells in a row, without their labels. */
const ROW = '& table tbody tr[data-row]';
const TWO_LINES = {
  [`${ROW} td div`]: { minWidth: 0 },
  [ROW]: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 1.5 },
  [`${ROW} > :first-of-type`]: { flexBasis: '100%' },
  [`${ROW} > td[data-label]`]: { display: 'block', width: 'auto', minWidth: 0, p: 0, border: 0 },
  [`${ROW} > td[data-label]:not([data-actions])::before`]: { display: 'none' },
  [`${ROW} > td[data-none]`]: { display: 'none' },
} as const;

export function TaskList(props: {
  words: Words;
  tasks: readonly Task[];
  byId: ReadonlyMap<string, Task>;
  links: readonly TaskLink[];
  onOpen(id: string): void;
  ref?: Ref<HTMLDivElement>;
}) {
  const { words, byId, onOpen } = props;
  const { t } = words;
  const narrow = useNarrow();
  const [shown, setShown] = useState(STEP);
  // As on the chart: said of the task the link leads to.
  const broken = new Set(props.links.filter((link) => link.broken).map((link) => link.target_id));
  const depth = (task: Task): number => {
    let deep = 0;
    for (let at = task.parent_id; at !== null && deep < DEEPEST; at = byId.get(at)?.parent_id ?? null) deep += 1;
    return deep;
  };
  const columns = [
    {
      key: 'name',
      label: t('app.gantt.task.name'),
      room: '14rem',
      cell: (task: Task) => {
        const group = task.parent_id === null ? undefined : byId.get(task.parent_id);
        return (
          <Box
            component="span"
            sx={{ display: 'inline-block', paddingInlineStart: depth(task) * 2, fontWeight: task.group ? 700 : 500 }}
          >
            <Button
              variant="text"
              aria-haspopup="dialog"
              onClick={() => onOpen(task.id)}
              sx={{ p: 0, minWidth: 0, minHeight: 0, textAlign: 'start', color: 'inherit', font: 'inherit' }}
            >
              {task.name}
            </Button>
            {group && <span className="visually-hidden"> {t('app.gantt.task.in', { group: group.name })}</span>}
          </Box>
        );
      },
    },
    { key: 'dates', label: t('app.gantt.plans.dates'), cell: (task: Task) => taskDates(words, task) },
    {
      key: 'duration',
      label: t('app.gantt.task.duration'),
      cell: (task: Task) => (task.milestone ? t('app.gantt.task.milestone') : duration(words, task.duration)),
    },
    { key: 'progress', label: t('app.gantt.plans.progress'), cell: (task: Task) => percent(words, task.progress) },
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
  ];

  return (
    <Box ref={props.ref} {...(narrow && { sx: TWO_LINES })}>
      <AdminList
        rows={props.tasks.slice(0, shown)}
        rowKey={(task) => task.id}
        columns={columns}
        caption={t('app.gantt.task.caption')}
        empty={t('app.gantt.task.none')}
      />
      {props.tasks.length > shown && (
        <Button sx={{ mt: 1 }} onClick={() => setShown(shown + STEP)}>
          {t('app.gantt.task.more')}
        </Button>
      )}
    </Box>
  );
}
