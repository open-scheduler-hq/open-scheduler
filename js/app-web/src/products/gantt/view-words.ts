/** What a plan's columns are called where a view names them: its filter, its dialogs and its table. */

import { OWN } from './chart-data';
import type { FieldDef, Key } from './rows';
import type { T } from './words';

const LABELS: Readonly<Record<Exclude<Key, `field:${string}`>, string>> = {
  number: 'app.gantt.chart.number',
  name: 'app.gantt.task.name',
  start: 'app.gantt.plan.form.start',
  end: 'app.gantt.plan.form.end',
  duration: 'app.gantt.task.duration',
  progress: 'gantt.column.progress',
  status: 'app.gantt.dialog.status',
  deadline: 'app.gantt.dialog.deadline',
  slack: 'app.gantt.view.slack',
  critical: 'app.gantt.task.critical',
  late: 'app.gantt.task.late',
  parked: 'app.gantt.task.parked',
  milestone: 'app.gantt.task.milestone',
};

/** `t` is the plan's (`Words`): a milestone is called as it calls one. */
export function columnLabel(t: T, key: Key, fields: readonly FieldDef[]): string {
  if (key.startsWith(OWN)) return fields.find((field) => OWN + field.key === key)?.label ?? key.slice(OWN.length);
  return t(LABELS[key as keyof typeof LABELS]);
}
