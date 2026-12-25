/**
 * Planning's heatmap (M10 spec §7.2): utilization as a table of rows (people, teams or job roles) by buckets (weeks or
 * months). Each cell has the level the Schedule's strip gives it (the core's `utilizationLevel`: calm up to 80 %, full
 * up to 100 %, over above; away; off) in the strip's colours, and writes its percent, so no cell says its level by
 * colour alone; one over 100 % says so in words too, and a full or over one is marked by lines as the strip's are.
 * Too wide for the screen, it scrolls sideways with the names kept in place, and its end edge fades while there is
 * more to scroll (`planning-heatmap-more`, looked at again on each scroll and change of size).
 */
import { styled } from '@mui/material/styles';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import { type UtilizationValue, utilizationLevel, utilizationPercent } from '@open-scheduler/core';
import { useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n/provider';

/**
 * Whether a box that scrolls sideways hides part of what it holds past its end edge. A right-to-left box scrolls
 * from 0 down; a zoomed page scrolls in fractions of a pixel, so the last one counts as the end.
 */
export function moreToScroll(box: { scrollLeft: number; scrollWidth: number; clientWidth: number }): boolean {
  return Math.abs(box.scrollLeft) + box.clientWidth < box.scrollWidth - 1;
}

/**
 * The colour of each level's cells, light and dark, as the strip has them (`.os-u-calm` and the others in the elements'
 * styles; a host recolours both through `--os-utilization-…`). A test compares the two and measures the text on each.
 */
export const HEAT = {
  calm: ['#a5d6a7', '#2e6b34'],
  full: ['#ffb74d', '#8a5a00'],
  over: ['#c62828', '#d32f2f'],
  away: ['#bdbdbd', '#5a5a5a'],
} as const;

const heat = (level: keyof typeof HEAT) => `var(--os-utilization-${level}, light-dark(${HEAT[level].join(', ')}))`;

/** The end edge fades out: a mask, so it shows on any ground, light or dark. */
const fade = (to: 'left' | 'right') => ({
  maskImage: `linear-gradient(to ${to}, #000 calc(100% - 2.5rem), transparent)`,
});

const Scrolling = styled('div')(({ theme }) => {
  const { palette } = theme.vars ?? theme;
  const line = '2px solid var(--line)';
  return {
    maxWidth: '100%',
    overflowX: 'auto',
    marginBottom: 8,
    '&.planning-heatmap-more': fade('right'),
    '&.planning-heatmap-more:dir(rtl)': fade('left'),
    '& table': {
      width: 'auto',
      borderCollapse: 'separate',
      borderSpacing: 2,
      fontVariantNumeric: 'tabular-nums',
    },
    '& th, & td': { border: 0, padding: '6px 8px', fontSize: '0.8125rem', textAlign: 'center', whiteSpace: 'nowrap' },
    '& thead th': { fontWeight: 550, color: palette.text.secondary },
    // The names, and their heading, stay in place while the cells scroll by under them.
    '& tr > th:first-of-type': {
      position: 'sticky',
      insetInlineStart: 0,
      zIndex: 1,
      maxWidth: '10rem',
      // Beside a side bar there is room for a whole long name.
      [theme.breakpoints.up('md')]: { maxWidth: '22rem' },
      paddingInlineStart: 0,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      textAlign: 'start',
      backgroundColor: palette.background.default,
    },
    '& tbody th': { fontWeight: 400, color: palette.text.primary },
    '& td': {
      '--line': 'var(--os-utilization-text-color, var(--os-text))',
      position: 'relative',
      isolation: 'isolate',
      minWidth: '3.5rem',
      borderRadius: 4,
      color: 'var(--os-utilization-text-color, var(--os-text))',
    },
    '& [data-level="calm"]': { background: heat('calm') },
    '& [data-level="full"]': { background: heat('full') },
    '& [data-level="over"]': {
      background: heat('over'),
      color: 'var(--os-utilization-over-text-color, #fff)',
      fontWeight: 700,
    },
    // Without colour too: a line at the top of a full cell, and one at the bottom as well when it's over. Under the
    // percent, above the cell's colour.
    '& :is([data-level="full"], [data-level="over"])::after': {
      content: '""',
      position: 'absolute',
      inset: 0,
      zIndex: -1,
      borderBlockStart: line,
      pointerEvents: 'none',
    },
    '& [data-level="over"]::after': { borderBlockEnd: line },
    '& [data-level="away"]': {
      background: `repeating-linear-gradient(135deg, ${heat('away')} 0 3px, transparent 3px 6px)`,
    },
    // The word stands on the page's own colour: on the stripes it would look struck through.
    '& [data-level="away"] > span': { padding: '1px 4px', borderRadius: 3, background: palette.background.default },
    '& [data-level="off"]': { color: palette.text.secondary },
  };
});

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
  const box = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const look = () => setMore(moreToScroll(element));
    look();
    element.addEventListener('scroll', look, { passive: true });
    window.addEventListener('resize', look);
    // The box narrows with the page; the table widens with its columns and names (the same table throughout).
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(look);
    observer?.observe(element);
    const table = element.firstElementChild;
    if (table) observer?.observe(table);
    return () => {
      element.removeEventListener('scroll', look);
      window.removeEventListener('resize', look);
      observer?.disconnect();
    };
  }, []);
  return (
    <Scrolling ref={box} className={more ? 'planning-heatmap planning-heatmap-more' : 'planning-heatmap'}>
      <Table>
        <caption className="visually-hidden">{props.caption}</caption>
        <TableHead>
          <TableRow>
            <TableCell scope="col">{props.corner}</TableCell>
            {props.columns.map((column) => (
              <TableCell key={column.key} scope="col">
                {column.label}
              </TableCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {props.rows.map((row) => (
            <TableRow key={row.key}>
              <TableCell component="th" scope="row">
                {row.name}
              </TableCell>
              {props.columns.map((column, index) => (
                <HeatCell key={column.key} value={row.values[index]} />
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Scrolling>
  );
}

function HeatCell(props: { value: UtilizationValue | undefined }) {
  const { t, tag } = useI18n();
  const { value } = props;
  const level = value ? utilizationLevel(value) : 'off';
  if (level === 'away') {
    return (
      <TableCell data-level={level}>
        <span>{t('app.planning.reports.away')}</span>
      </TableCell>
    );
  }
  if (level === 'off' || value?.ratio === null || value?.ratio === undefined) {
    return (
      <TableCell data-level={level}>
        <span aria-hidden="true">–</span>
        <span className="visually-hidden">{t('app.planning.reports.off')}</span>
      </TableCell>
    );
  }
  return (
    <TableCell data-level={level}>
      {utilizationPercent(tag, value.ratio)}
      {level === 'over' && (
        <>
          {' '}
          <span className="visually-hidden">{t('app.planning.reports.over')}</span>
        </>
      )}
    </TableCell>
  );
}
