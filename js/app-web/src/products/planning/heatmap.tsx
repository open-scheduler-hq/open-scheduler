/**
 * Planning's heatmap (M10 spec §7.2): utilization as a table of rows (people, teams or job roles) by buckets (weeks or
 * months). Each cell has the level the Schedule's strip gives it (the core's `utilizationLevel`: calm up to 80 %, full
 * up to 100 %, over above; away; off) in the strip's colours, and writes its percent, so no cell says its level by
 * colour alone; one over 100 % says so in words too, and a full or over one is marked by lines as the strip's are.
 */
import { type UtilizationValue, utilizationLevel, utilizationPercent } from '@open-scheduler/core';
import { useI18n } from '../../i18n/provider';

export interface HeatRow {
  key: string;
  name: string;
  /** One a bucket, in the columns' order. */
  values: readonly UtilizationValue[];
}

export function Heatmap(props: {
  /** What the table is, for those who hear it. */
  caption: string;
  /** The rows' column's heading: "Person", "Team". */
  corner: string;
  /** The buckets' headings, in order. */
  columns: readonly { key: string; label: string }[];
  rows: readonly HeatRow[];
}) {
  return (
    <div className="planning-heatmap">
      <table>
        <caption className="visually-hidden">{props.caption}</caption>
        <thead>
          <tr>
            <th scope="col" className="planning-heatmap-corner">
              {props.corner}
            </th>
            {props.columns.map((column) => (
              <th key={column.key} scope="col" className="planning-heatmap-bucket">
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {props.rows.map((row) => (
            <tr key={row.key}>
              <th scope="row" className="planning-heatmap-name">
                {row.name}
              </th>
              {props.columns.map((column, index) => (
                <HeatCell key={column.key} value={row.values[index]} />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function HeatCell(props: { value: UtilizationValue | undefined }) {
  const { t, tag } = useI18n();
  const { value } = props;
  const level = value ? utilizationLevel(value) : 'off';
  const className = `planning-heat planning-heat-${level}`;
  if (level === 'away') return <td className={className}>{t('app.planning.reports.away')}</td>;
  if (level === 'off' || value?.ratio === null || value?.ratio === undefined) {
    return (
      <td className={className}>
        <span aria-hidden="true">–</span>
        <span className="visually-hidden">{t('app.planning.reports.off')}</span>
      </td>
    );
  }
  return (
    <td className={className}>
      {utilizationPercent(tag, value.ratio)}
      {level === 'over' && (
        <>
          {' '}
          <span className="visually-hidden">{t('app.planning.reports.over')}</span>
        </>
      )}
    </td>
  );
}
