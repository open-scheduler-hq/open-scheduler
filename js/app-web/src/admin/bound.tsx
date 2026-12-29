/**
 * A rule's bound: a whole number and a unit, or the stored value "As saved" when no single unit says it. The form reads
 * it by its fields' names, `<at>.amount` and `<at>.unit`.
 */
import Box from '@mui/material/Box';
import { useState } from 'react';
import { useI18n } from '../i18n/provider';
import { Field, FieldGroup, SelectField } from '../ui/field';
import { Pair } from '../ui/pair';
import { DURATION_UNITS, type DurationUnit, splitDuration } from './duration';
import { Extra } from './editor-row';

/** Of the number and the unit: their group's name stands over both, and only who can't see it has to be told more. */
const UNSEEN_LABELS = {
  '& .MuiInputLabel-root': {
    position: 'absolute',
    width: '1px',
    height: '1px',
    margin: '-1px',
    overflow: 'hidden',
    clipPath: 'inset(50%)',
    whiteSpace: 'nowrap',
  },
} as const;

export function Bound(props: {
  at: string;
  legend: string;
  value: string | null;
  /** The unit offered first when nothing is stored. */
  unit: DurationUnit;
  /** The least number it takes. */
  least?: 0 | 1;
  /** Short, in one line, for bounds side by side. */
  compact?: boolean;
  disabled: boolean;
  onChange?(): void;
}) {
  const { t } = useI18n();
  const split = props.value ? splitDuration(props.value) : null;
  const saved = props.value && !split ? props.value : null;
  const [unit, setUnit] = useState<string>(saved ? 'saved' : (split?.unit ?? props.unit));
  const amount = (
    <Field
      name={`${props.at}.amount`}
      label={t('app.rules.number')}
      type="number"
      min={String(props.least ?? 0)}
      step="1"
      inputMode="numeric"
      defaultValue={split?.amount ?? ''}
      disabled={props.disabled || unit === 'saved'}
    />
  );
  const units = (
    <SelectField
      name={`${props.at}.unit`}
      label={t('app.rules.unit')}
      options={[
        ...(saved ? [{ value: 'saved', label: t('app.rules.asSaved', { value: saved }) }] : []),
        ...DURATION_UNITS.map((item) => ({ value: item, label: t(`app.rules.unit.${item}`) })),
      ]}
      value={unit}
      disabled={props.disabled}
      onChange={(value) => {
        setUnit(value);
        props.onChange?.();
      }}
    />
  );
  if (props.compact) {
    return (
      <FieldGroup name={props.at} legend={props.legend} sx={{ flex: '0 1 13rem' }}>
        <Box sx={{ display: 'flex', gap: 1, position: 'relative', ...UNSEEN_LABELS }}>
          <Box hidden={unit === 'saved'} sx={{ flex: '0 0 5rem', '&[hidden]': { display: 'none' } }}>
            {amount}
          </Box>
          <Box sx={{ flex: '1 1 0', minWidth: 0 }}>{units}</Box>
        </Box>
      </FieldGroup>
    );
  }
  return (
    <FieldGroup name={props.at} legend={props.legend}>
      <Pair>
        <Extra hidden={unit === 'saved'}>{amount}</Extra>
        {units}
      </Pair>
    </FieldGroup>
  );
}
