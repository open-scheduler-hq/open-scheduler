/**
 * What a plan's view consists of besides its filter (M12 spec §5.1), a dialog each: which columns there are and in
 * which order, what the rows are sorted and grouped by, and what the bars have their colors from. What is chosen shows
 * at once; saving it in a view is another thing.
 */
import ArrowDownwardOutlined from '@mui/icons-material/ArrowDownwardOutlined';
import ArrowUpwardOutlined from '@mui/icons-material/ArrowUpwardOutlined';
import Box from '@mui/material/Box';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import { useEffect, useRef, useState } from 'react';
import { SelectField } from '../../ui/field';
import { useFormState } from '../../ui/form';
import { FormDialog } from '../../ui/form-dialog';
import { Hint } from '../../ui/hint';
import { type FieldDef, isKey, type Key, type ViewSettings } from './rows';
import { coloring } from './shown';
import { ALWAYS, MOST_SORTS, offered } from './view-state';
import { columnLabel } from './view-words';
import type { T } from './words';

interface PartProps {
  t: T;
  now: ViewSettings;
  fields: readonly FieldDef[];
  onClose(): void;
  onView(patch: Partial<ViewSettings>): void;
}

/** `shown`: the columns that are there now, in their order. */
export function ColumnsDialog(props: PartProps & { shown: readonly Key[]; onColumns(keys: Key[]): void }) {
  const { t, fields } = props;
  const rows = useRef<readonly Key[]>(props.shown);
  return (
    <FormDialog
      title={t('app.gantt.view.columns.title')}
      submit={t('app.gantt.view.apply')}
      onClose={props.onClose}
      onSubmit={async () => {
        const same =
          rows.current.length === props.shown.length && rows.current.every((key, n) => key === props.shown[n]);
        if (!same) props.onColumns([...rows.current]);
      }}
    >
      <Hint>{t('app.gantt.view.columns.about')}</Hint>
      <ColumnRows t={t} fields={fields} shown={props.shown} onRows={(keys) => (rows.current = keys)} />
    </FormDialog>
  );
}

function ColumnRows(props: {
  t: T;
  fields: readonly FieldDef[];
  shown: readonly Key[];
  onRows(ticked: readonly Key[]): void;
}) {
  const { t, fields, onRows } = props;
  const { edited } = useFormState();
  const [rows, setRows] = useState(() => [
    ...props.shown.map((key) => ({ key, on: true })),
    ...offered(fields).flatMap((key) => (props.shown.includes(key) ? [] : [{ key, on: false }])),
  ]);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  /** The button that has the focus once its row has moved: the first of these that isn't off. */
  const [focus, setFocus] = useState<readonly string[] | null>(null);
  useEffect(() => {
    if (!focus) return;
    setFocus(null);
    focus
      .map((name) => buttons.current.get(name))
      .find((button) => button && !button.disabled)
      ?.focus();
  }, [focus]);
  const change = (next: typeof rows) => {
    setRows(next);
    onRows(next.filter(({ on }) => on).map(({ key }) => key));
    edited();
  };
  const first = ALWAYS.length;
  const move = (n: number, by: -1 | 1) => {
    const row = rows[n];
    if (!row) return;
    const moved = rows.filter((_, at) => at !== n);
    moved.splice(n + by, 0, row);
    change(moved);
    setFocus((by < 0 ? ['up', 'down'] : ['down', 'up']).map((way) => `${row.key}.${way}`));
  };
  return (
    <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
      {rows.map(({ key, on }, n) => {
        const name = columnLabel(t, key, fields);
        const stays = ALWAYS.includes(key);
        const tool = (way: 'up' | 'down', off: boolean) => (
          <IconButton
            ref={(element) => {
              if (element) buttons.current.set(`${key}.${way}`, element);
              else buttons.current.delete(`${key}.${way}`);
            }}
            aria-label={t(`app.gantt.view.columns.${way}`, { name })}
            title={t(`app.fieldDefs.${way}`)}
            disabled={off}
            onClick={() => move(n, way === 'up' ? -1 : 1)}
            color="inherit"
          >
            {way === 'up' ? <ArrowUpwardOutlined fontSize="small" /> : <ArrowDownwardOutlined fontSize="small" />}
          </IconButton>
        );
        return (
          <Box
            component="li"
            key={key}
            data-column={key}
            sx={{
              display: 'flex',
              alignItems: 'center',
              minHeight: 42,
              '&:not(:last-child)': { borderBottom: 1, borderColor: 'divider' },
            }}
          >
            <FormControlLabel
              label={name}
              sx={{
                flex: '1 1 auto',
                minWidth: 0,
                mr: 1,
                '& .MuiFormControlLabel-label': { overflowWrap: 'anywhere' },
              }}
              control={
                <Checkbox
                  checked={on}
                  disabled={stays}
                  onChange={(_, checked) => change(rows.map((row) => (row.key === key ? { key, on: checked } : row)))}
                />
              }
            />
            {!stays && (
              <Box sx={{ flex: 'none', display: 'flex', color: 'text.secondary' }}>
                {tool('up', n === first)}
                {tool('down', n === rows.length - 1)}
              </Box>
            )}
          </Box>
        );
      })}
    </Box>
  );
}

const PAIR = {
  display: 'grid',
  gridTemplateColumns: { xs: '1fr', sm: 'minmax(0, 1.6fr) minmax(0, 1fr)' },
  gap: 2,
  alignItems: 'start',
} as const;

const SORTS = ['by', 'then', 'third'] as const;

export function SortDialog(props: PartProps) {
  const { t, now, fields } = props;
  /** What each of the three sorts by; '': nothing, and what follows then sorts by nothing either. */
  const [by, setBy] = useState<readonly string[]>(() =>
    Array.from({ length: MOST_SORTS }, (_, n) => now.sort[n]?.key ?? ''),
  );
  const columns = offered(fields).filter((key) => key !== 'number');
  const named = (key: Key) => ({ value: key, label: columnLabel(t, key, fields) });
  const groups = ['status', 'critical', 'late', ...fields.map(({ key }): Key => `field:${key}`)] as Key[];
  const shown = SORTS.slice(0, 1 + by.indexOf('') || SORTS.length);
  return (
    <FormDialog
      title={t('app.gantt.view.sort.title')}
      submit={t('app.gantt.view.apply')}
      onClose={props.onClose}
      onSubmit={async (form) => {
        const sort = shown.flatMap((_, n): ViewSettings['sort'] => {
          const key = by[n] ?? '';
          return isKey(key) ? [{ key, down: form.get(`sort.${n}.down`) === 'down' }] : [];
        });
        const groupBy = String(form.get('groupBy') ?? '');
        props.onView({
          sort: sort.filter(({ key }, n) => sort.findIndex((each) => each.key === key) === n),
          groupBy: groupBy === '' ? null : (groupBy as ViewSettings['groupBy']),
        });
      }}
    >
      {shown.map((which, n) => (
        <Box key={which} sx={PAIR}>
          <SelectField
            name={`sort.${n}.key`}
            label={t(`app.gantt.view.sort.${which}`)}
            value={by[n] ?? ''}
            onChange={(key) => setBy(by.map((each, at) => (at === n ? key : at > n && key === '' ? '' : each)))}
            options={[
              { value: '', label: t(n === 0 ? 'app.gantt.view.sort.none' : 'app.gantt.view.sort.nothing') },
              ...columns.filter((key) => !by.slice(0, n).includes(key)).map(named),
            ]}
          />
          {by[n] !== '' && (
            <SelectField
              name={`sort.${n}.down`}
              label={t('app.gantt.view.sort.direction')}
              defaultValue={now.sort[n]?.down ? 'down' : 'up'}
              options={(['up', 'down'] as const).map((value) => ({ value, label: t(`app.gantt.view.sort.${value}`) }))}
            />
          )}
        </Box>
      ))}
      <SelectField
        name="groupBy"
        label={t('app.gantt.view.groupBy')}
        defaultValue={now.groupBy ?? ''}
        options={[{ value: '', label: t('app.gantt.view.groupBy.none') }, ...groups.map(named)]}
      />
    </FormDialog>
  );
}

export function ColorDialog(props: PartProps) {
  const { t, now, fields } = props;
  const title = t('app.gantt.view.color.title');
  const options = [
    ['none', t('app.gantt.view.color.none')],
    ['status', columnLabel(t, 'status', fields)],
    ['critical', t('app.gantt.chart.critical')],
    ...coloring(fields).map((field) => [`field:${field.key}`, field.label]),
  ] as [ViewSettings['colorBy'], string][];
  return (
    <FormDialog
      title={title}
      maxWidth="xs"
      submit={t('app.gantt.view.apply')}
      onClose={props.onClose}
      onSubmit={async (form) => props.onView({ colorBy: form.get('colorBy') as ViewSettings['colorBy'] })}
    >
      <RadioGroup
        name="colorBy"
        aria-label={title}
        defaultValue={options.some(([value]) => value === now.colorBy) ? now.colorBy : 'none'}
      >
        {options.map(([value, label]) => (
          <FormControlLabel key={value} value={value} label={label} control={<Radio />} />
        ))}
      </RadioGroup>
    </FormDialog>
  );
}
