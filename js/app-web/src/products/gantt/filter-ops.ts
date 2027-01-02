/** What a filter's condition can ask of a column (M12 spec §5.1): only what makes sense for what is in it. */
import { OWN } from './chart-data';
import { type Column, type Condition, columnOf, type Key, type RowsContext } from './rows';

export type Op = Condition['op'];

const OPS: Readonly<Record<Column['kind'], readonly Op[]>> = {
  text: ['contains', 'is', 'isNot'],
  date: ['is', 'before', 'after'],
  number: ['is', 'less', 'more'],
  boolean: ['is'],
  choice: ['is', 'isNot'],
};

const EMPTY: readonly Op[] = ['empty', 'notEmpty'];

/** What can be without a value: a task's dates, its slack once it is done, and the plan's own fields. */
const mayBeEmpty = (key: Key) => key.startsWith(OWN) || ['start', 'end', 'deadline', 'slack'].includes(key);

type Asked = Pick<RowsContext, 'fields' | 'statuses'>;

export function opsFor(key: Key, context: Asked): Op[] {
  return [...OPS[columnOf(key, context).kind], ...(mayBeEmpty(key) ? EMPTY : [])];
}

/** Whether `op` compares with something. */
export const takesValue = (op: Op): boolean => !EMPTY.includes(op);

/** `condition` about another column: what still makes sense there stays. */
export function aboutColumn(condition: Condition, key: Key, context: Asked): Condition {
  const [before, after] = [columnOf(condition.key, context), columnOf(key, context)];
  const ops = opsFor(key, context);
  const op = ops.includes(condition.op) ? condition.op : (ops[0] as Op);
  const kept = before.kind === after.kind && after.kind !== 'choice' ? condition.value : undefined;
  const value = after.kind === 'boolean' ? (kept ?? true) : kept;
  return { key, op, ...(value !== undefined && { value }) };
}
