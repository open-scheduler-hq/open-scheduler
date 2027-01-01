/**
 * The tasks without a date (M12 spec §5.1): a list beside the chart, above the list on a phone. One tap opens a task at
 * its start. Drawing on a task's row in the chart gives it dates too.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { Folded } from '../../ui/folded';
import type { Task } from './data';
import { isParked, type Words } from './words';

/** Parked ones have no dates either, but they are out of the plan and not waiting for one. */
export const withoutDate = (tasks: readonly Task[], byId: ReadonlyMap<string, Task>): Task[] =>
  tasks.filter((task) => task.unscheduled && !isParked(task, byId));

export function Unscheduled(props: {
  words: Words;
  /** Not empty: with none there is nothing to show. */
  tasks: readonly Task[];
  /** Without it, the names open their task to read. */
  onDate?(id: string): void;
  onOpen(id: string): void;
}) {
  const { t } = props.words;
  return (
    <Folded summary={t('app.gantt.unscheduled.title', { count: props.tasks.length })} open>
      <Box
        component="ul"
        sx={{ listStyle: 'none', p: 0, m: 0, display: 'flex', flexWrap: 'wrap', columnGap: 3, rowGap: 1 }}
      >
        {props.tasks.map((task) => (
          <Box
            component="li"
            key={task.id}
            // A line of its own in the narrow column beside the chart.
            sx={{
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 1,
              width: { xl: '100%' },
              overflowWrap: 'anywhere',
            }}
          >
            <Button
              variant="text"
              aria-haspopup="dialog"
              onClick={() => props.onOpen(task.id)}
              sx={{ p: 0, minWidth: 0, textAlign: 'start', color: 'inherit' }}
            >
              {task.name}
            </Button>
            {props.onDate && (
              <Box>
                <Button
                  size="small"
                  aria-haspopup="dialog"
                  aria-label={t('app.gantt.unscheduled.giveNamed', { name: task.name })}
                  onClick={() => props.onDate?.(task.id)}
                >
                  {t('app.gantt.unscheduled.give')}
                </Button>
              </Box>
            )}
          </Box>
        ))}
      </Box>
    </Folded>
  );
}
