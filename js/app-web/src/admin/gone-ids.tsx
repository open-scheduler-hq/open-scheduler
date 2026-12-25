/**
 * Lists of ids that may name something gone: an overlap rule's, a quota's or a
 * blocked period's booking types, a blocked period's tree entries. The library checks every id on each write, so such
 * a list is sent only when it changes, and then without the gone ids; the form says so beside the list beforehand.
 * Dropping never turns a list into `[]`, which means "every type", "the whole tree" or "this type".
 */
import Box from '@mui/material/Box';
import { useI18n } from '../i18n/provider';
import { Notice } from '../ui/notice';
import { formProblem } from './refusal';

/** "It names 2 entries that no longer exist; saving a change to this list drops them." (nothing when `count` is 0) */
export function GoneNote(props: { count: number }) {
  const { t } = useI18n();
  if (props.count === 0) return null;
  return (
    <Box sx={{ mt: 1 }}>
      <Notice kind="info">{t('app.goneIds.note', { count: props.count })}</Notice>
    </Box>
  );
}

/** `chosen` without the ids `known` lacks; a formProblem at `name` when that leaves nothing of a list that had some. */
export function keptIds(chosen: readonly string[], known: ReadonlySet<string>, name: string): string[] {
  const kept = chosen.filter((id) => known.has(id));
  if (kept.length === 0 && chosen.length > 0) {
    throw formProblem([{ path: name.split('.'), code: 'app.goneIds.empty' }]);
  }
  return kept;
}
