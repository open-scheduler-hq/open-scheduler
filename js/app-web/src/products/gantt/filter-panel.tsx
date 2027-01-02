/**
 * The filter of a plan's view (M12 spec §5.1): a button in the bar that says how many conditions are on, and under it
 * a panel as the timeline has one (`elements/src/filter-panel.ts`): beside the plan, not over it, and every change
 * applies at once. Escape closes it and gives the focus back, and a press elsewhere closes it. On a phone it is a
 * dialog over the page. How many tasks are found is read out once the typing has stopped.
 */
import AddOutlined from '@mui/icons-material/AddOutlined';
import CloseOutlined from '@mui/icons-material/CloseOutlined';
import FilterListOutlined from '@mui/icons-material/FilterListOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';
import MenuItem from '@mui/material/MenuItem';
import OutlinedInput from '@mui/material/OutlinedInput';
import Paper from '@mui/material/Paper';
import Popper from '@mui/material/Popper';
import Select from '@mui/material/Select';
import { type KeyboardEvent, type Ref, useEffect, useId, useImperativeHandle, useRef, useState } from 'react';
import { useNarrow } from '../../shell/narrow';
import { FLOAT } from '../../theme/theme';
import { DayField } from '../../ui/day-field';
import { Dialog, DialogBody, DialogFoot } from '../../ui/dialog';
import { FLOATING, inFloating } from '../../ui/floating';
import { useTouch } from '../../ui/pointer';
import type { Settings } from './data';
import { aboutColumn, opsFor, takesValue } from './filter-ops';
import { type Choice, type Condition, columnOf, type Filter, isKey, type Key } from './rows';
import { countOn, offered, withoutRows } from './view-state';
import { columnLabel } from './view-words';
import type { Words } from './words';

/** What is typed is asked once the hand rests: a large plan takes a moment for it. */
const REST_MS = 200;
/** How long nothing changes before the number found is read out. */
const SAY_MS = 900;

interface FilterProps {
  words: Words;
  settings: Settings;
  filter: Filter;
  /** How many tasks it finds. */
  found: number;
  onFilter(filter: Filter): void;
}

export function FilterButton(props: FilterProps & { ref?: Ref<HTMLButtonElement> | undefined }) {
  const { t } = props.words;
  const narrow = useNarrow();
  const id = useId();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useImperativeHandle(props.ref, () => button.current as HTMLButtonElement);
  const count = countOn(props.filter);

  useEffect(() => {
    if (!open || narrow) return;
    const outside = ({ target }: PointerEvent) => {
      if (!(target instanceof Element)) return;
      // An open list and a calendar of the panel's stand at the end of the document.
      if (panel.current?.contains(target) || button.current?.contains(target) || inFloating(target)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [open, narrow]);

  const onKeyDown = (event: KeyboardEvent) => {
    // What floats over the panel closes by itself first; React hears its keys here too.
    if (event.key !== 'Escape' || !open || (event.target instanceof Element && inFloating(event.target))) return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    button.current?.focus();
  };

  return (
    <>
      <Button
        ref={button}
        startIcon={<FilterListOutlined />}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open && !narrow ? id : undefined}
        onClick={() => setOpen(!open)}
        onKeyDown={onKeyDown}
        sx={{ minWidth: 0, ...(count > 0 && { '&&': { fontWeight: 550, borderColor: 'primary.main' } }) }}
      >
        {t('app.gantt.filter.button', { count })}
      </Button>
      {open && !narrow && (
        // In its place among the page's controls, for Tab; fixed, as the plan's frame cuts off what reaches past it.
        <Popper
          open
          disablePortal
          anchorEl={button.current}
          placement="bottom-start"
          popperOptions={{ strategy: 'fixed' }}
          modifiers={[
            { name: 'offset', options: { offset: [0, 4] } },
            { name: 'preventOverflow', options: { padding: 8 } },
          ]}
          sx={{ zIndex: 'appBar' }}
        >
          <Paper
            ref={panel}
            id={id}
            role="dialog"
            aria-modal={false}
            aria-label={t('app.gantt.filter.title')}
            onKeyDown={onKeyDown}
            // It floats as the app's menus do.
            sx={{
              width: 'min(37rem, 100vw - 16px)',
              maxHeight: 'min(32rem, 70dvh)',
              overflowY: 'auto',
              p: 2,
              borderRadius: '10px',
              boxShadow: FLOAT,
            }}
          >
            <FilterFields {...props} />
          </Paper>
        </Popper>
      )}
      {open && narrow && (
        <Dialog title={t('app.gantt.filter.title')} onClose={() => setOpen(false)} parts>
          <DialogBody foot>
            <FilterFields {...props} />
          </DialogBody>
          <DialogFoot>
            <Button variant="contained" color="primary" fullWidth onClick={() => setOpen(false)}>
              {t('app.gantt.filter.show')}
            </Button>
          </DialogFoot>
        </Dialog>
      )}
    </>
  );
}

/** A condition as it stands in the panel: it keeps its controls while others come and go. */
type RowOf = Condition & { id: number };
interface Draft {
  text: string;
  match: Filter['match'];
  rows: RowOf[];
}

const filterOf = ({ text, match, rows }: Draft): Filter => ({
  text,
  match,
  conditions: rows.map(({ id: _, ...condition }) => condition),
});

function FilterFields(props: FilterProps) {
  const { words, settings, filter, found, onFilter } = props;
  const { t } = words;
  const ids = useRef(0);
  const draftOf = ({ text, match, conditions }: Filter): Draft => ({
    text,
    match,
    rows: conditions.map((condition) => {
      ids.current += 1;
      return { ...condition, id: ids.current };
    }),
  });
  const [draft, setDraft] = useState(() => draftOf(filter));
  /** The filter as the page last had it from here, or gave it: another one comes from elsewhere. */
  const known = useRef(JSON.stringify(filter));
  const waiting = useRef<{ timer: ReturnType<typeof setTimeout>; filter: Filter } | null>(null);
  const report = useRef(onFilter);
  report.current = onFilter;
  const search = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const add = useRef<HTMLButtonElement>(null);

  const send = (next: Filter) => {
    known.current = JSON.stringify(next);
    report.current(next);
  };
  const flush = useRef(() => {});
  flush.current = () => {
    if (!waiting.current) return;
    clearTimeout(waiting.current.timer);
    const { filter: last } = waiting.current;
    waiting.current = null;
    send(last);
  };
  /** `typed`: letter by letter, so it's asked a moment later. */
  const change = (next: Draft, typed = false) => {
    setDraft(next);
    if (waiting.current) clearTimeout(waiting.current.timer);
    waiting.current = { filter: filterOf(next), timer: setTimeout(() => flush.current(), typed ? REST_MS : 0) };
  };
  // Closed at once after typing: it still counts.
  useEffect(() => () => flush.current(), []);

  const said = JSON.stringify(filter);
  if (said !== known.current && !waiting.current) {
    known.current = said;
    setDraft(draftOf(filter));
  }

  useEffect(() => search.current?.focus(), []);

  const set = (id: number, to: Condition, typed = false) =>
    change({ ...draft, rows: draft.rows.map((row) => (row.id === id ? { ...to, id } : row)) }, typed);
  /** Where the focus goes once a row has come or gone. */
  const [focus, setFocus] = useState<number | 'add' | null>(null);
  useEffect(() => {
    if (focus === null) return;
    setFocus(null);
    const row = body.current?.querySelector(`[data-condition="${focus}"]`);
    (row?.querySelector<HTMLElement>('[role="combobox"], select') ?? add.current)?.focus();
  }, [focus]);
  const append = () => {
    ids.current += 1;
    change({ ...draft, rows: [...draft.rows, { id: ids.current, key: 'status', op: 'is' }] });
    setFocus(ids.current);
  };
  const remove = (n: number) => {
    const beside = draft.rows[n + 1] ?? draft.rows[n - 1];
    change({ ...draft, rows: draft.rows.filter((_, at) => at !== n) });
    setFocus(beside?.id ?? 'add');
  };

  const on = countOn(filter) > 0;
  const sentence = on ? t('app.gantt.filter.found', { count: found }) : '';
  const [spoken, setSpoken] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setSpoken(sentence), SAY_MS);
    return () => clearTimeout(timer);
  }, [sentence]);

  const full = draft.rows.length >= 50;
  return (
    <Box ref={body} sx={{ display: 'grid', gap: 1.5, minWidth: 0 }}>
      <OutlinedInput
        size="small"
        fullWidth
        type="search"
        inputRef={search}
        value={draft.text}
        onChange={(event) => change({ ...draft, text: event.target.value }, true)}
        placeholder={t('app.gantt.filter.search')}
        inputProps={{ 'aria-label': t('app.gantt.filter.search'), maxLength: 200 }}
      />
      {draft.rows.length > 1 && (
        <Pick
          label={t('app.gantt.filter.match')}
          value={draft.match}
          onChange={(match) => change({ ...draft, match: match === 'any' ? 'any' : 'all' })}
          options={(['all', 'any'] as const).map((value) => ({ value, label: t(`app.gantt.filter.match.${value}`) }))}
          width="fit-content"
        />
      )}
      {draft.rows.map(({ id, ...condition }, n) => (
        <ConditionRow
          key={id}
          id={id}
          n={n + 1}
          words={words}
          settings={settings}
          condition={condition}
          onChange={(to, typed) => set(id, to, typed)}
          onRemove={() => remove(n)}
        />
      ))}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
        <Button ref={add} size="small" startIcon={<AddOutlined />} disabled={full} onClick={append}>
          {t('app.gantt.filter.add')}
        </Button>
        <Button
          size="small"
          variant="text"
          disabled={draft.text === '' && draft.rows.length === 0}
          onClick={() => {
            change(draftOf(withoutRows().filter));
            search.current?.focus();
          }}
        >
          {t('app.gantt.filter.clear')}
        </Button>
        <Box component="span" aria-hidden="true" sx={{ ml: 'auto', color: 'text.secondary', fontSize: '0.875rem' }}>
          {sentence}
        </Box>
        <span role="status" className="visually-hidden">
          {spoken}
        </span>
      </Box>
    </Box>
  );
}

/** One of a few, named by what reads it out: the panel has no room for a label over each. */
function Pick(props: {
  label: string;
  value: string;
  options: readonly Choice[];
  onChange(value: string): void;
  width?: string;
}) {
  const { label, options } = props;
  const touch = useTouch();
  return (
    <Select
      size="small"
      native={touch}
      value={props.value}
      onChange={(event) => props.onChange(event.target.value)}
      {...(touch ? { inputProps: { 'aria-label': label } } : { SelectDisplayProps: { 'aria-label': label } })}
      MenuProps={{ ...FLOATING, slotProps: { paper: { sx: { maxHeight: 360 } } } }}
      sx={{ width: props.width ?? '100%', minWidth: 0 }}
    >
      {options.map(({ value, label: text }) =>
        touch ? (
          <option key={value} value={value}>
            {text}
          </option>
        ) : (
          <MenuItem key={value} value={value}>
            {text}
          </MenuItem>
        ),
      )}
    </Select>
  );
}

/** The column, the comparison and the value beside each other; on a phone the value has a line of its own. */
const ROW = {
  display: 'grid',
  gridTemplateColumns: { xs: 'minmax(0, 1fr) minmax(0, 1fr) auto', sm: '10.5rem 10.5rem minmax(0, 1fr) auto' },
  gap: 1,
  alignItems: 'center',
  border: 0,
  m: 0,
  p: 0,
  minWidth: 0,
  '& > *': { minWidth: 0 },
  '& > .value': { gridColumn: { xs: '1 / -1', sm: 'auto' } },
} as const;

function ConditionRow(props: {
  id: number;
  n: number;
  words: Words;
  settings: Settings;
  condition: Condition;
  onChange(to: Condition, typed?: boolean): void;
  onRemove(): void;
}) {
  const { n, words, settings, condition, onChange } = props;
  const { t } = words;
  const { fields, statuses } = settings;
  const { key, op } = condition;
  const { kind } = columnOf(key, settings);
  const narrow = useNarrow();
  const ops = opsFor(key, settings);
  // A view may come from a newer page: what it asks stays to be seen.
  const comparisons = ops.includes(op) ? ops : [...ops, op];
  const columns = offered(fields).filter((each) => each !== 'number' || key === 'number');
  const value = (
    <Box key="value" className="value">
      {takesValue(op) && (
        <ValueField
          key={key}
          id={props.id}
          words={words}
          settings={settings}
          condition={condition}
          onChange={onChange}
        />
      )}
    </Box>
  );
  const remove = (
    <IconButton
      key="remove"
      aria-label={t('app.gantt.filter.remove', { n })}
      title={t('app.gantt.filter.remove', { n })}
      onClick={props.onRemove}
    >
      <CloseOutlined fontSize="small" />
    </IconButton>
  );
  return (
    <Box component="fieldset" data-condition={props.id} sx={ROW}>
      <legend className="visually-hidden">{t('app.gantt.filter.row', { n })}</legend>
      <Pick
        label={t('app.gantt.filter.column')}
        value={key}
        onChange={(to) => isKey(to) && onChange(aboutColumn(condition, to, { fields, statuses }))}
        options={columns.map((each) => ({ value: each, label: columnLabel(t, each, fields) }))}
      />
      {comparisons.length > 1 ? (
        <Pick
          label={t('app.gantt.filter.op')}
          value={op}
          onChange={(to) => onChange({ ...condition, op: to as Condition['op'] })}
          options={comparisons.map((each) => ({
            value: each,
            label: t(`app.gantt.filter.op.${kind === 'date' && each === 'is' ? 'on' : each}`),
          }))}
        />
      ) : (
        <Box component="span" sx={{ px: 1.5 }}>
          {t('app.gantt.filter.op.is')}
        </Box>
      )}
      {/* As they are seen, for Tab: on a phone the value is under the rest. */}
      {narrow ? [remove, value] : [value, remove]}
    </Box>
  );
}

/** How many of a column's unit the field has for one of the reader's: a time plan counts minutes, and people hours. */
const scaleOf = (key: Key, unit: Words['unit']) => (unit === 'time' && ['duration', 'slack'].includes(key) ? 60 : 1);

function ValueField(props: {
  id: number;
  words: Words;
  settings: Settings;
  condition: Condition;
  onChange(to: Condition, typed?: boolean): void;
}) {
  const { words, settings, condition, onChange } = props;
  const { t } = words;
  const { key, op, value } = condition;
  const label = t('app.gantt.filter.value');
  const column = columnOf(key, settings);
  const set = (to: Condition['value'] | undefined, typed = false) =>
    onChange({ key, op, ...(to !== undefined && { value: to }) }, typed);
  const scale = scaleOf(key, words.unit);
  const [typed, setTyped] = useState(() => (typeof value === 'number' ? String(value / scale) : ''));
  switch (column.kind) {
    case 'choice': {
      const chosen = Array.isArray(value) ? value : value === undefined || value === '' ? [] : [String(value)];
      const names = new Map(column.choices.map((choice) => [choice.value, choice.label]));
      return (
        <Select
          multiple
          displayEmpty
          size="small"
          value={chosen}
          onChange={({ target }) => set(typeof target.value === 'string' ? target.value.split(',') : target.value)}
          renderValue={(these) =>
            these.length > 0 ? (
              these.map((each) => names.get(each) ?? each).join(', ')
            ) : (
              <Box component="span" sx={{ color: 'text.secondary' }}>
                {t('app.gantt.filter.value.choose')}
              </Box>
            )
          }
          SelectDisplayProps={{ 'aria-label': label }}
          MenuProps={{ ...FLOATING, slotProps: { paper: { sx: { maxHeight: 360 } } } }}
          sx={{ width: '100%' }}
        >
          {column.choices.map((choice) => (
            <MenuItem key={choice.value} value={choice.value} sx={{ py: 0, pl: 0.5 }}>
              <Checkbox size="small" checked={chosen.includes(choice.value)} tabIndex={-1} />
              {choice.label}
            </MenuItem>
          ))}
        </Select>
      );
    }
    case 'boolean':
      return (
        <Pick
          label={label}
          value={value === false || value === 'false' ? 'no' : 'yes'}
          onChange={(to) => set(to === 'yes')}
          options={(['yes', 'no'] as const).map((each) => ({ value: each, label: t(`app.gantt.value.${each}`) }))}
        />
      );
    case 'date':
      return (
        <Box sx={{ '& .field > .MuiFormLabel-root, & .field > label': UNSEEN, '& .field': { m: 0 } }}>
          <DayField
            name={`filter.${props.id}`}
            label={label}
            value={typeof value === 'string' ? value : ''}
            onChange={(day) => set(day === '' ? undefined : day)}
          />
        </Box>
      );
    case 'number': {
      const unit = ['duration', 'slack'].includes(key)
        ? t(`app.gantt.filter.unit.${words.unit}`)
        : key === 'progress' && '%';
      return (
        <OutlinedInput
          size="small"
          fullWidth
          type="number"
          value={typed}
          onChange={({ target }) => {
            setTyped(target.value);
            const number = target.value === '' ? Number.NaN : Number(target.value);
            set(Number.isFinite(number) ? number * scale : undefined, true);
          }}
          endAdornment={unit && <InputAdornment position="end">{unit}</InputAdornment>}
          inputProps={{ 'aria-label': unit ? `${label} (${unit})` : label, step: 'any' }}
        />
      );
    }
  }
  return (
    <OutlinedInput
      size="small"
      fullWidth
      value={Array.isArray(value) ? value.join(', ') : String(value ?? '')}
      onChange={({ target }) => set(target.value === '' ? undefined : target.value, true)}
      inputProps={{ 'aria-label': label, maxLength: 200 }}
    />
  );
}

/** Out of sight, still read out. */
const UNSEEN = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clipPath: 'inset(50%)',
  whiteSpace: 'nowrap',
} as const;
