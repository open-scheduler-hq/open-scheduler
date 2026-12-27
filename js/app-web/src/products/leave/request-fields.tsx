/** The fields of Leave's request form that show more than their text: whom it's for, which leave, and the halves. */
import Box from '@mui/material/Box';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import { type ReactNode, useEffect, useRef } from 'react';
import { useI18n } from '../../i18n/provider';
import { SelectField } from '../../ui/field';
import { FieldShell, useFieldParts } from '../../ui/field-shell';
import { firstControl } from '../../ui/focus';
import { useFormState } from '../../ui/form';
import { PersonAvatar } from '../../ui/person-avatar';
import { SearchField } from '../../ui/search-field';
import type { LeaveData, LeavePerson } from './data';
import type { Part } from './dates';
import { TypeDot } from './parts';

/** From this many people on, one is found by typing. */
const MANY = 20;

interface PersonProps {
  label: string;
  people: readonly LeavePerson[];
  /** '' while nobody is chosen. */
  value: string;
  onChange(id: string): void;
}

export function PersonField(props: PersonProps) {
  const many = props.people.length >= MANY;
  const box = useRef<HTMLDivElement>(null);
  const before = useRef(many);
  // The people come after the form, whose first field this is: a search in the list's place takes over its focus.
  useEffect(() => {
    if (before.current !== many && document.activeElement === document.body && box.current) {
      firstControl(box.current)?.focus();
    }
    before.current = many;
  }, [many]);
  return (
    <Box ref={box} sx={{ display: 'grid', minWidth: 0 }}>
      <PersonList {...props} many={many} />
    </Box>
  );
}

function PersonList(props: PersonProps & { many: boolean }) {
  const { t } = useI18n();
  const { label, people, value, onChange } = props;
  if (props.many) {
    return (
      <SearchField
        name="resources"
        label={label}
        value={value}
        placeholder={t('app.leave.request.choose')}
        onChange={onChange}
        options={people.map((person) => ({
          value: person.id,
          label: person.name,
          ...(person.team ? { detail: person.team } : {}),
        }))}
      />
    );
  }
  return (
    <SelectField
      name="resources"
      label={label}
      value={value}
      onChange={onChange}
      options={[
        ...(value ? [] : [{ value: '', label: t('app.leave.request.choose') }]),
        ...people.map((person) => ({
          value: person.id,
          label: person.name,
          icon: <PersonAvatar name={person.name} size={24} />,
        })),
      ]}
    />
  );
}

export function TypeField(props: {
  label: string;
  types: LeaveData['types'];
  value: string;
  onChange(id: string): void;
}) {
  return (
    <SelectField
      name="booking_type_id"
      label={props.label}
      value={props.value}
      onChange={props.onChange}
      options={props.types.map((type) => ({
        value: type.id,
        label: type.name,
        icon: <TypeDot color={type.color} />,
      }))}
    />
  );
}

/** Which part of a day: two or three buttons side by side, one of them always pressed. */
export function PartField(props: {
  name: string;
  label: string;
  value: Part;
  options: readonly { value: Part; label: ReactNode }[];
  onChange(value: Part): void;
}) {
  const parts = useFieldParts(props.name, undefined);
  const { edited } = useFormState();
  const group = useRef<HTMLDivElement>(null);
  return (
    <FieldShell
      name={props.name}
      label={props.label}
      parts={parts}
      onLabel={() => group.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus()}
    >
      <ToggleButtonGroup
        ref={group}
        exclusive
        size="small"
        fullWidth
        value={props.value}
        onChange={(_, next: Part | null) => {
          if (!next) return; // the pressed one again, which would leave none
          edited();
          props.onChange(next);
        }}
        aria-labelledby={parts.labelId}
        aria-describedby={parts.described}
      >
        {props.options.map((option) => (
          <ToggleButton key={option.value} value={option.value} sx={{ lineHeight: 1.3 }}>
            {option.label}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
    </FieldShell>
  );
}
