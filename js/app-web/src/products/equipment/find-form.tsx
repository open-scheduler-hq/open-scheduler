/**
 * What Find & book asks (M10 spec §6.3): a name, a time, a category, a site and how many, and whether only what is free
 * shows. Every change goes to the page at once; the name's once typing stops.
 */
import CalendarMonthOutlined from '@mui/icons-material/CalendarMonthOutlined';
import SearchRounded from '@mui/icons-material/SearchRounded';
import TuneRounded from '@mui/icons-material/TuneRounded';
import Badge from '@mui/material/Badge';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import Drawer from '@mui/material/Drawer';
import FormControlLabel from '@mui/material/FormControlLabel';
import InputAdornment from '@mui/material/InputAdornment';
import OutlinedInput from '@mui/material/OutlinedInput';
import Switch from '@mui/material/Switch';
import type { Theme } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { dateFormat } from '@open-scheduler/core';
import { type ReactElement, useEffect, useId, useRef, useState } from 'react';
import { SEARCH_DELAY } from '../../admin/finder';
import { useI18n } from '../../i18n/provider';
import { DayField, TimeField } from '../../ui/day-field';
import { Field, SelectField } from '../../ui/field';
import { FieldShell, useFieldParts } from '../../ui/field-shell';
import { FLOATING } from '../../ui/floating';
import type { EquipmentData } from './data';
import { CategoryIcon } from './parts';

/** The longest name the server searches for. */
export const MAX_NAME = 200;

export interface Choice {
  startDay: string;
  startTime: string;
  endDay: string;
  endTime: string;
  /** A category's id, or '' for all. */
  category: string;
  /** A site's id, or '' for all. */
  site: string;
  /** How many, or '' for a booking's usual amount. */
  amount: string;
  /** A part of an item's name or place, or '' for every one. */
  name: string;
  /** Whether everything shows, not only what is free. */
  all: boolean;
}

/** When, for a narrow window's button: "Mar 22, 10:00 – 11:00 AM", the day without its year. */
export const shortSpan = (tag: string, timeZone: string, start: string, end: string) =>
  dateFormat(tag, { timeZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).formatRange(
    new Date(start),
    new Date(Math.max(Date.parse(start), Date.parse(end))),
  );

interface FindFormProps {
  data: EquipmentData;
  choice: Choice;
  step: number;
  errors: { start?: string; end?: string };
  /** The time picked, in short words; null while it's incomplete. */
  when: string | null;
  onChange(next: Partial<Choice>): void;
}

/** The form in one box; on a narrow window the search and the categories, the rest in a sheet two buttons open. */
export function FindForm(props: FindFormProps) {
  const { t } = useI18n();
  const narrow = useMediaQuery((theme: Theme) => theme.breakpoints.down('md'), { noSsr: true });
  if (narrow) return <NarrowForm {...props} />;
  return (
    <Card
      component="search"
      aria-label={t('app.equipment.find.search')}
      sx={{ display: 'grid', gap: 2, p: 2, overflow: 'visible' }}
    >
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 1.5 }}>
        <Box sx={{ flex: '1 1 180px', maxWidth: { md: 'none', lg: 560 } }}>
          <NameField value={props.choice.name} onChange={(name) => props.onChange({ name })} />
        </Box>
        {/* As wide as the four need; on a line of their own they give way together, where the window has less. */}
        <Box
          sx={{
            flex: '0 1 592px',
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 152fr) minmax(0, 132fr) minmax(0, 152fr) minmax(0, 132fr)',
            gap: 1,
          }}
        >
          <Times {...props} />
        </Box>
        <Box sx={{ width: 150, '&:empty': { display: 'none' } }}>
          <SiteField {...props} />
        </Box>
        <Box sx={{ width: 100 }}>
          <AmountField {...props} />
        </Box>
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2 }}>
        <Categories {...props} />
        <OnlyFree {...props} />
      </Box>
    </Card>
  );
}

function NarrowForm(props: FindFormProps) {
  const { t } = useI18n();
  const { choice, errors, when, onChange } = props;
  const [open, setOpen] = useState(false);
  const title = useId();
  const wrong = errors.start ?? errors.end;
  const more = Number(choice.site !== '') + Number(choice.amount !== '');
  return (
    <Box component="search" aria-label={t('app.equipment.find.search')} sx={{ display: 'grid', gap: 1.5 }}>
      <NameField value={choice.name} onChange={(name) => onChange({ name })} />
      <Box sx={{ display: 'flex', gap: 1 }}>
        <Button
          color={wrong ? 'error' : 'inherit'}
          startIcon={<CalendarMonthOutlined />}
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
          sx={{ flex: 1, minWidth: 0, justifyContent: 'flex-start', textAlign: 'start', whiteSpace: 'normal' }}
        >
          {wrong ?? when ?? t('app.equipment.find.search')}
        </Button>
        <Badge badgeContent={more} color="primary">
          <Button startIcon={<TuneRounded />} aria-haspopup="dialog" onClick={() => setOpen(true)}>
            {t('app.equipment.find.filters')}
          </Button>
        </Badge>
      </Box>
      <Categories {...props} />
      <Drawer
        {...FLOATING}
        anchor="bottom"
        open={open}
        onClose={() => setOpen(false)}
        slotProps={{
          paper: {
            role: 'dialog',
            'aria-modal': true,
            'aria-labelledby': title,
            sx: { maxHeight: '90dvh', borderRadius: '16px 16px 0 0', p: 2, display: 'grid', gap: 2 },
          },
        }}
      >
        <Typography id={title} variant="h2">
          {t('app.equipment.find.search')}
        </Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 11fr) minmax(0, 9fr)', gap: 2 }}>
          <Times {...props} />
        </Box>
        <SiteField {...props} />
        <AmountField {...props} hint />
        <OnlyFree {...props} />
        <Button variant="contained" color="primary" size="large" onClick={() => setOpen(false)}>
          {t('app.equipment.find.show')}
        </Button>
      </Drawer>
    </Box>
  );
}

/** A part of an item's name or place: the list follows once typing stops. */
function NameField(props: { value: string; onChange(name: string): void }) {
  const { t } = useI18n();
  const parts = useFieldParts('q', undefined);
  const [text, setText] = useState(props.value);
  // What was told to the page and hasn't come back from it: the address is drawn a moment later, and typing goes on
  // meanwhile. The page's value counts when it's none of these (the filters taken back, the browser's Back).
  const told = useRef<string[]>([]);
  useEffect(() => {
    const at = told.current.indexOf(props.value);
    told.current.splice(0, at < 0 ? told.current.length : at + 1);
    if (at < 0) setText(props.value);
  }, [props.value]);
  const latest = useRef(props.onChange);
  latest.current = props.onChange;
  useEffect(() => {
    const wanted = text.trim();
    if (wanted === props.value) return;
    const timer = setTimeout(() => {
      told.current.push(wanted);
      latest.current(wanted);
    }, SEARCH_DELAY);
    return () => clearTimeout(timer);
  }, [text, props.value]);
  return (
    <FieldShell name="q" label={t('app.equipment.find.name')} parts={parts}>
      <OutlinedInput
        id={parts.id}
        name="q"
        type="search"
        value={text}
        placeholder={t('app.equipment.find.namePlaceholder')}
        onChange={(event) => setText(event.target.value)}
        slotProps={{ input: { maxLength: MAX_NAME, enterKeyHint: 'search' } }}
        startAdornment={
          <InputAdornment position="start" sx={{ mr: 0 }}>
            <SearchRounded aria-hidden="true" fontSize="small" />
          </InputAdornment>
        }
      />
    </FieldShell>
  );
}

/** The start and the end, a day and a time each, none of which can be left out; what is wrong is under the time. */
function Times(props: FindFormProps) {
  const { t } = useI18n();
  const { choice, errors, onChange } = props;
  const id = useId();
  return (
    <>
      <DayField
        name="startDay"
        required
        label={t('app.equipment.find.startDay')}
        value={choice.startDay}
        error={errors.start}
        errorId={`${id}-start`}
        showError={false}
        onChange={(value) => onChange({ startDay: value })}
      />
      <TimeField
        name="startTime"
        required
        label={t('app.equipment.find.startTime')}
        step={props.step}
        value={choice.startTime}
        error={errors.start}
        errorId={`${id}-start`}
        onChange={(value) => onChange({ startTime: value })}
      />
      <DayField
        name="endDay"
        required
        label={t('app.equipment.find.endDay')}
        value={choice.endDay}
        error={errors.end}
        errorId={`${id}-end`}
        showError={false}
        onChange={(value) => onChange({ endDay: value })}
      />
      <TimeField
        name="endTime"
        required
        label={t('app.equipment.find.endTime')}
        step={props.step}
        value={choice.endTime}
        error={errors.end}
        errorId={`${id}-end`}
        onChange={(value) => onChange({ endTime: value })}
      />
    </>
  );
}

function SiteField(props: FindFormProps) {
  const { t } = useI18n();
  if (props.data.sites.length === 0) return null;
  return (
    <SelectField
      name="site"
      label={t('app.equipment.find.site')}
      value={props.choice.site}
      options={[
        { value: '', label: t('app.equipment.find.allSites') },
        ...props.data.sites.map((item) => ({ value: item.id, label: item.label })),
      ]}
      onChange={(site) => props.onChange({ site })}
    />
  );
}

/** `hint`: whether there is room for what an empty one means; without it, it's read out and shown on pointing at it. */
function AmountField(props: FindFormProps & { hint?: boolean }) {
  const { t } = useI18n();
  const hint = t('app.equipment.find.amountHint');
  return (
    <Field
      name="amount"
      type="number"
      inputMode="numeric"
      min={1}
      step={1}
      label={t('app.equipment.find.amount')}
      {...(props.hint ? { hint } : { title: hint })}
      placeholder={t('app.equipment.find.any')}
      value={props.choice.amount}
      onChange={(event) => props.onChange({ amount: event.target.value })}
    />
  );
}

function OnlyFree(props: FindFormProps) {
  const { t } = useI18n();
  return (
    <FormControlLabel
      control={<Switch checked={!props.choice.all} onChange={(_, checked) => props.onChange({ all: !checked })} />}
      label={t('app.equipment.find.onlyFree')}
      sx={{ flex: 'none', mr: 0 }}
    />
  );
}

/** The categories as buttons in a row, "All categories" first; on a narrow window the row scrolls sideways. */
function Categories(props: FindFormProps) {
  const { t } = useI18n();
  const { choice, data, onChange } = props;
  const button = (id: string, label: string, icon?: ReactElement) => {
    const on = choice.category === id;
    return (
      <Chip
        key={id}
        component="button"
        type="button"
        clickable
        aria-pressed={on}
        label={label}
        {...(icon ? { icon } : {})}
        color={on ? 'primary' : 'default'}
        variant={on ? 'filled' : 'outlined'}
        onClick={() => onChange({ category: id })}
        sx={{
          position: 'relative',
          flex: 'none',
          height: { xs: 36, md: 32 },
          px: 0.5,
          fontSize: '0.8125rem',
          // A finger's 44 px, in a row that looks no taller.
          '&::after': { content: '""', position: 'absolute', inset: '-5px 0' },
        }}
      />
    );
  };
  return (
    <Box
      role="group"
      aria-label={t('app.equipment.find.category')}
      sx={{
        display: 'flex',
        flexWrap: { xs: 'nowrap', md: 'wrap' },
        gap: 1,
        minWidth: 0,
        // To the window's edges, as the row goes on behind them.
        mx: { xs: -1.5, sm: -2, md: 0 },
        px: { xs: 1.5, sm: 2, md: 0 },
        py: { xs: 0.5, md: 0 },
        overflowX: { xs: 'auto', md: 'visible' },
        scrollbarWidth: 'none',
      }}
    >
      {button('', t('app.equipment.find.allCategories'))}
      {data.categories.map((item) => button(item.id, item.name, <CategoryIcon category={item} fontSize="small" />))}
    </Box>
  );
}
