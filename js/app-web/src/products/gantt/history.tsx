/**
 * A plan's history (M12 spec §4.6): every change with who made it and when, the newest first, by day; of all tasks, or
 * of one. Read again when the plan moves on.
 */
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import Typography from '@mui/material/Typography';
import { useEffect, useRef } from 'react';
import { unwrap } from '../../api/problems';
import { usePaged } from '../../api/use-paged';
import { useClients } from '../../session/session';
import { Empty } from '../../ui/empty';
import { Loaded, ShowMore } from '../../ui/loaded';
import { SearchField } from '../../ui/search-field';
import type { HistoryEntry, Task } from './data';
import { asFound } from './task-dialog';
import { historyLines, type Words } from './words';

export function History(props: {
  planId: string;
  words: Words;
  tasks: readonly Task[];
  revision: number;
  /** The one task whose changes are shown, or null: all of them. */
  about: string | null;
  onAbout(id: string): void;
}) {
  const { products } = useClients();
  const { planId, about, words, revision } = props;
  const { t, tag } = words;
  const paged = usePaged<HistoryEntry>(
    (cursor, signal) =>
      unwrap(
        products.GET('/v1/plugins/products/gantt/plans/{plan_id}/history', {
          params: {
            path: { plan_id: planId },
            query: { ...(about && { task: about }), ...(cursor !== null && { cursor }) },
          },
          signal,
        }),
      ),
    [products, planId, about],
    (entry) => entry.id,
  );
  const seen = useRef(revision);
  const { again } = paged;
  useEffect(() => {
    if (seen.current === revision) return;
    seen.current = revision;
    again();
  }, [revision, again]);

  const day = new Intl.DateTimeFormat(tag, { dateStyle: 'full' });
  const time = new Intl.DateTimeFormat(tag, { timeStyle: 'short' });
  const days = new Map<string, HistoryEntry[]>();
  for (const entry of paged.items ?? []) {
    const key = day.format(new Date(entry.created_at));
    days.set(key, [...(days.get(key) ?? []), entry]);
  }

  return (
    <Box sx={{ mt: 2, maxWidth: '60rem' }}>
      <Box sx={{ maxWidth: '24rem', mb: 2 }}>
        <SearchField
          name="about"
          label={t('app.gantt.task.name')}
          placeholder={t('app.gantt.history.allTasks')}
          options={asFound(props.tasks, props.tasks)}
          value={about ?? ''}
          onChange={props.onAbout}
        />
      </Box>
      <Loaded loading={paged.loading && paged.items === undefined} problem={paged.problem} reload={paged.reload}>
        {paged.items?.length === 0 && <Empty title={t('app.gantt.history.empty')} />}
        {[...days].map(([heading, entries]) => (
          <Box component="section" key={heading} sx={{ mb: 3 }}>
            <Typography variant="h2" sx={{ fontSize: '1rem', mb: 1 }}>
              {heading}
            </Typography>
            <Card>
              {entries.map((entry) => (
                <Box key={entry.id} sx={{ px: 2, py: 1.25, '& + &': { borderTop: 1, borderColor: 'divider' } }}>
                  <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                    {time.format(new Date(entry.created_at))} ·{' '}
                    <Box component="span" sx={{ fontWeight: 550, color: 'text.primary' }}>
                      {entry.own ? t('app.gantt.history.you') : (entry.user_name ?? t('app.gantt.history.somebody'))}
                    </Box>
                  </Typography>
                  {historyLines(words, entry, about !== null).map((line, n) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: one change's sentences, in their order
                    <Typography key={n} sx={{ overflowWrap: 'anywhere' }}>
                      {line}
                    </Typography>
                  ))}
                </Box>
              ))}
            </Card>
          </Box>
        ))}
        <ShowMore more={paged.more} loading={paged.loading} onMore={paged.showMore} />
      </Loaded>
    </Box>
  );
}
