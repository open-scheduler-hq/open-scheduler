/**
 * A plan's statuses as rows of a form (M12 spec §4.4): color, name and what each counts as, moved and removed with
 * buttons, as the fields beside them are. Its controls have the body's paths as names (`statuses.1.name`), so what the
 * server finds wrong stands at them; `statusesOf` (settings-form.ts) reads them.
 */
import ArrowDownwardOutlined from '@mui/icons-material/ArrowDownwardOutlined';
import ArrowUpwardOutlined from '@mui/icons-material/ArrowUpwardOutlined';
import CloseOutlined from '@mui/icons-material/CloseOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n/provider';
import { Field, FieldGroup, SelectField } from '../../ui/field';
import type { Status } from './data';

/** What a new status starts with, one after the other: told apart from ours and from each other. */
const COLORS = ['#a07cc5', '#d08a3e', '#3f9aa3', '#c2607a'];

const CATEGORIES = ['todo', 'doing', 'done'] as const;

interface Row {
  id: number;
  /** Null for a new one, which gets its key from its name when it's saved. */
  status: Status | null;
  color: string;
}

/** Color, name and category beside each other, with the buttons at the end; on a phone the name has a line. */
const ROW = {
  display: 'grid',
  gridTemplateColumns: {
    xs: 'minmax(7.5rem, 1fr) minmax(8.5rem, 1fr)',
    sm: '8rem minmax(0, 1fr) minmax(9rem, 11rem) auto',
  },
  gap: '10px 12px',
  alignItems: 'end',
  '& > *': { minWidth: 0 },
  '& > .name': { gridColumn: { xs: '1 / -1', sm: 'auto' }, order: { xs: -1, sm: 0 } },
  '& > .tools': { gridColumn: { xs: '1 / -1', sm: 'auto' }, justifySelf: 'end' },
} as const;

export function StatusesEditor(props: {
  legend: string;
  hint: string;
  defaultValue: readonly Status[];
  /** Every control off: only to read. */
  disabled: boolean;
}) {
  const { t } = useI18n();
  const next = useRef(props.defaultValue.length);
  const [rows, setRows] = useState<Row[]>(() =>
    props.defaultValue.map((status, id) => ({ id, status, color: status.color })),
  );
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const add = useRef<HTMLButtonElement>(null);
  /** Where the focus goes once a row has moved or gone: to one of a row's buttons, the first that isn't off. */
  const [focus, setFocus] = useState<readonly string[] | null>(null);
  useEffect(() => {
    if (!focus) return;
    setFocus(null);
    const found = focus.map((name) => buttons.current.get(name)).find((button) => button && !button.disabled);
    (found ?? add.current)?.focus();
  }, [focus]);

  const move = (n: number, by: -1 | 1) => {
    const row = rows[n];
    if (!row) return;
    const moved = rows.filter((_, at) => at !== n);
    moved.splice(n + by, 0, row);
    setRows(moved);
    setFocus((by < 0 ? ['up', 'down'] : ['down', 'up']).map((what) => `${row.id}.${what}`));
  };
  const remove = (n: number) => {
    const beside = rows[n + 1] ?? rows[n - 1];
    setRows(rows.filter((_, at) => at !== n));
    setFocus(beside ? [`${beside.id}.remove`] : []);
  };

  const tool = (row: Row, what: string, label: string, sign: ReactNode, off: boolean, press: () => void) => (
    <IconButton
      ref={(element) => {
        if (element) buttons.current.set(`${row.id}.${what}`, element);
        else buttons.current.delete(`${row.id}.${what}`);
      }}
      aria-label={label}
      title={label}
      disabled={props.disabled || off}
      onClick={press}
      color="inherit"
    >
      {sign}
    </IconButton>
  );

  return (
    <FieldGroup name="statuses" legend={props.legend} hint={props.hint}>
      {rows.map((row, n) => (
        <Box
          component="fieldset"
          key={row.id}
          sx={{ border: 0, borderTop: 1, borderColor: 'divider', m: 0, p: 0, pt: 1.5, minWidth: 0 }}
        >
          <legend className="visually-hidden">{t('app.gantt.settings.status.row', { n: n + 1 })}</legend>
          <input type="hidden" name={`statuses.${n}.key`} value={row.status?.key ?? ''} />
          <Box sx={ROW}>
            <Field
              name={`statuses.${n}.color`}
              label={t('app.gantt.plan.form.color')}
              type="color"
              defaultValue={row.color}
              disabled={props.disabled}
            />
            <Field
              name={`statuses.${n}.name`}
              className="name"
              label={t('app.gantt.plans.name')}
              autoComplete="off"
              maxLength={60}
              defaultValue={row.status?.name ?? ''}
              disabled={props.disabled}
            />
            <SelectField
              name={`statuses.${n}.category`}
              label={t('app.gantt.settings.status.category')}
              defaultValue={row.status?.category ?? 'doing'}
              disabled={props.disabled}
              options={CATEGORIES.map((value) => ({ value, label: t(`app.gantt.status.${value}`) }))}
            />
            <Box className="tools" sx={{ display: 'flex', color: 'text.secondary' }}>
              {tool(row, 'up', t('app.fieldDefs.up'), <ArrowUpwardOutlined fontSize="small" />, n === 0, () =>
                move(n, -1),
              )}
              {tool(
                row,
                'down',
                t('app.fieldDefs.down'),
                <ArrowDownwardOutlined fontSize="small" />,
                n === rows.length - 1,
                () => move(n, 1),
              )}
              {tool(
                row,
                'remove',
                t('app.gantt.settings.status.remove'),
                <CloseOutlined fontSize="small" />,
                false,
                () => remove(n),
              )}
            </Box>
          </Box>
        </Box>
      ))}
      <Button
        ref={add}
        disabled={props.disabled}
        onClick={() => {
          const id = next.current;
          next.current += 1;
          setRows([...rows, { id, status: null, color: COLORS[id % COLORS.length] ?? '' }]);
        }}
      >
        {t('app.gantt.settings.status.add')}
      </Button>
    </FieldGroup>
  );
}
