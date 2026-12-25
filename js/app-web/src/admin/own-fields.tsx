/**
 * The app's own editors of the built-in types of a custom field, on the shared fields of `src/ui`; a plugin's type has
 * its plugin's (custom-fields.tsx). A value is what the API takes: a text, a number, true or false, a day as ISO text,
 * a choice's value or a list of them, people and groups as `{kind, id}`, a picture's file id; null for none. A stored
 * list of a shape its editor can't show is kept until it is edited.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormControl from '@mui/material/FormControl';
import FormHelperText from '@mui/material/FormHelperText';
import FormLabel from '@mui/material/FormLabel';
import {
  type FieldDef,
  isProblem,
  type NamedPrincipal,
  type PrincipalKind,
  type PrincipalSource,
  ProblemError,
  principalKey,
} from '@open-scheduler/core';
import type { ImageFiles } from '@open-scheduler/elements/fields';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n/provider';
import { DayField } from '../ui/day-field';
import { CheckboxField, Field, FieldGroup, SelectField } from '../ui/field';
import { FieldTexts, useFieldParts } from '../ui/field-shell';
import { ChipsField } from './chips-field';
import { ChoiceLine } from './choices';
import { SEARCH_DELAY } from './finder';

/** The fewest characters a search for people takes (the server's). */
const SEARCH_FROM = 2;
const PICTURES = 'image/png,image/jpeg,image/webp';

type Entry = { kind: PrincipalKind; id: string };

function texts(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((item) => typeof item === 'string') ? [...value] : null;
}

function entries(value: unknown): Entry[] | null {
  if (!Array.isArray(value) || value.some((item) => principalKey(item) === null)) return null;
  return (value as Entry[]).map(({ kind, id }) => ({ kind, id }));
}

/** A list as the API takes it: an empty one is no value. */
function filled<T>(list: readonly T[]): readonly T[] | null {
  return list.length === 0 ? null : list;
}

function isDay(value: string): boolean {
  const time = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00Z`) : Number.NaN;
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(value);
}

/** What a field's editor holds of a stored value before anyone touches it: null for what it can't show. */
export function heldOf(def: FieldDef, stored: unknown): unknown {
  if (def.type === 'boolean') return def.required ? (typeof stored === 'boolean' ? stored : null) : stored === true;
  if (stored === undefined || stored === null) return null;
  switch (def.type) {
    case 'text':
      // A line of text holds no line break.
      return String(stored).replace(/[\r\n]/g, '') || null;
    case 'number':
      return typeof stored === 'number' ? stored : null;
    case 'date':
      return typeof stored === 'string' && isDay(stored) ? stored : null;
    case 'select': {
      if (def.multiple) {
        const list = texts(stored);
        return list ? filled(list) : stored;
      }
      return (def.options ?? []).some((option) => option.value !== '' && option.value === stored) ? stored : null;
    }
    case 'principals': {
      const list = entries(stored);
      return list ? filled(list) : stored;
    }
    default:
      return typeof stored === 'string' && stored !== '' ? stored : null;
  }
}

export interface OwnFieldProps {
  def: FieldDef;
  /** The name a refusal gives it, `fields.serial`. */
  name: string;
  /** What stands under it: its description, and what there is to know of its value. */
  hint: string | undefined;
  disabled: boolean;
  /** What it holds, as `heldOf` gives it. */
  value: unknown;
  onChange(value: unknown): void;
  principals: PrincipalSource;
  files: ImageFiles;
}

export function OwnField(props: OwnFieldProps) {
  const { def, name, hint, disabled, value, onChange } = props;
  const common = { name, label: def.label, hint, disabled };
  const required = def.required ?? false;
  switch (def.type) {
    case 'number':
      return (
        <Field
          {...common}
          required={required}
          type="number"
          step="any"
          defaultValue={typeof value === 'number' ? value : ''}
          onChange={({ currentTarget }) => {
            const typed = currentTarget.value;
            const number = Number(typed);
            onChange(typed === '' ? null : Number.isFinite(number) ? number : typed);
          }}
        />
      );
    case 'boolean':
      return required ? (
        <Answers {...props} />
      ) : (
        <CheckboxField {...common} defaultChecked={value === true} onChange={onChange} />
      );
    case 'date':
      return (
        <DayField
          {...common}
          required={required}
          defaultValue={typeof value === 'string' ? value : ''}
          onChange={(day) => onChange(day || null)}
        />
      );
    case 'select':
      return def.multiple ? (
        <Several {...props} />
      ) : (
        <SelectField
          {...common}
          required={required}
          options={[{ value: '', label: '' }, ...(def.options ?? [])]}
          value={typeof value === 'string' ? value : ''}
          onChange={(choice) => onChange(choice || null)}
        />
      );
    case 'principals':
      return <People {...props} />;
    case 'image':
      return <Picture {...props} />;
    case 'resource':
      // Its choices are the booking form's; here its id shows, and stays as it is.
      return <Field {...common} disabled defaultValue={typeof value === 'string' ? value : ''} />;
    default:
      return (
        <Field
          {...common}
          required={required}
          defaultValue={typeof value === 'string' ? value : ''}
          onChange={({ currentTarget }) => onChange(currentTarget.value || null)}
        />
      );
  }
}

/** A required yes or no: neither is picked until the person answers, so No is an answer too. */
function Answers({ def, name, hint, disabled, value, onChange }: OwnFieldProps) {
  const { t } = useI18n();
  const parts = useFieldParts(name, hint);
  return (
    <FormControl className="field" data-field={name} error={Boolean(parts.error)} disabled={disabled}>
      <FormLabel component="span" id={parts.labelId} sx={{ mb: 0.25, '&.Mui-focused': { color: 'text.primary' } }}>
        {def.label}
      </FormLabel>
      <Box
        role="radiogroup"
        aria-labelledby={parts.labelId}
        aria-describedby={parts.described}
        aria-required={true}
        aria-invalid={parts.error ? true : undefined}
        sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 3 }}
      >
        {[true, false].map((answer) => (
          <ChoiceLine
            key={String(answer)}
            kind="radio"
            name={name}
            value={String(answer)}
            label={t(answer ? 'ui.form.yes' : 'ui.form.no')}
            checked={value === answer}
            disabled={disabled}
            onChange={() => onChange(answer)}
          />
        ))}
      </Box>
      <FieldTexts parts={parts} />
    </FormControl>
  );
}

/** A choice list that holds several values; one that is offered no more stays until it is taken away. */
function Several({ def, name, hint, disabled, value, onChange }: OwnFieldProps) {
  const options = def.options ?? [];
  const chosen = texts(value) ?? [];
  const labelOf = (item: string) => options.find((option) => option.value === item)?.label ?? item;
  return (
    <ChipsField
      name={name}
      label={def.label}
      hint={hint}
      required={def.required ?? false}
      disabled={disabled}
      options={options}
      chosen={chosen.map((item) => ({ value: item, label: labelOf(item) }))}
      onChange={(values) => {
        const known = options.map((option) => option.value);
        // In the list's order, whichever was picked first.
        onChange(
          filled([...known.filter((item) => values.includes(item)), ...values.filter((item) => !known.includes(item))]),
        );
      }}
    />
  );
}

/** Whether the host's hooks can't find people at all. */
function unsupported(error: unknown): boolean {
  const problem = error instanceof Error && 'problem' in error ? error.problem : error;
  return isProblem(problem) && problem.code === 'principals.unsupported';
}

/**
 * People and groups, named through the library; one it doesn't know shows as its id. Where the host can't look them up
 * the list stays as it is, and the field says so.
 */
function People({ def, name, hint, disabled, value, onChange, principals }: OwnFieldProps) {
  const { t } = useI18n();
  const chosen = entries(value) ?? [];
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [available, setAvailable] = useState(true);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<readonly NamedPrincipal[] | null>(null);
  const [failed, setFailed] = useState(false);
  const named = useCallback(
    (list: readonly NamedPrincipal[]) =>
      setNames(
        (before) => new Map([...before, ...list.map((item) => [`${item.kind}:${item.id}`, item.name] as const)]),
      ),
    [],
  );

  // Whoever is there from the start; who is picked later comes with a name.
  const first = useRef(chosen.map((entry) => `${entry.kind}:${entry.id}`));
  useEffect(() => {
    if (first.current.length === 0) return;
    let current = true;
    principals.name(first.current).then(
      (list) => {
        if (current) named(list);
      },
      (error: unknown) => {
        // Else the ids show: no search has failed.
        if (current && unsupported(error)) setAvailable(false);
      },
    );
    return () => {
      current = false;
    };
  }, [principals, named]);

  useEffect(() => {
    setFailed(false);
    if (query.length < SEARCH_FROM) {
      setFound(null);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      principals.search(query, ['user', 'group']).then(
        (list) => {
          if (!current) return;
          named(list);
          setFound(list);
        },
        (error: unknown) => {
          if (!current) return;
          setFound(null);
          if (unsupported(error)) setAvailable(false);
          else setFailed(true); // a refusal or no network: say so, not "no one found"
        },
      );
    }, SEARCH_DELAY);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [principals, query, named]);

  return (
    <ChipsField
      name={name}
      label={def.label}
      hint={[hint, available ? null : t('ui.form.principals_unavailable')].filter(Boolean).join(' ') || undefined}
      required={def.required ?? false}
      disabled={disabled || !available}
      options={(found ?? []).map((item) => ({ value: `${item.kind}:${item.id}`, label: item.name }))}
      chosen={chosen.map(({ kind, id }) => ({ value: `${kind}:${id}`, label: names.get(`${kind}:${id}`) ?? id }))}
      search={{
        placeholder: t('ui.form.principals_search'),
        said: failed ? t('ui.form.principals_failed') : found?.length === 0 ? t('app.admin.nobodyFound') : '',
        onText: (text) => setQuery(text.trim()),
      }}
      onChange={(keys) =>
        onChange(
          filled(
            keys.map((key) => {
              const at = key.indexOf(':');
              return { kind: key.slice(0, at) as PrincipalKind, id: key.slice(at + 1) };
            }),
          ),
        )
      }
    />
  );
}

/**
 * A picture: uploaded as soon as it is picked, its value the file's id. A refusal is said under it and leaves the
 * picture it had. While one uploads "Remove" waits too, or the finished upload would put the picture back.
 */
function Picture({ def, name, hint, disabled, value, onChange, files }: OwnFieldProps) {
  const { t } = useI18n();
  const file = typeof value === 'string' ? value : null;
  const [shown, setShown] = useState<{ file: string; url: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  useEffect(() => {
    if (file === null) return;
    let current = true;
    void files.url(file).then((url) => {
      if (current && url !== null) setShown({ file, url });
    });
    return () => {
      current = false;
    };
  }, [file, files]);

  const upload = async (picked: File) => {
    setRefusal(null);
    setBusy(true);
    try {
      const made = await files.upload(picked);
      if (here.current) onChange(made.id);
    } catch (error) {
      setRefusal(error instanceof ProblemError ? t(error.problem.code, error.problem.params) : t('network.error'));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = ''; // the same file can be picked again
    }
  };

  const off = disabled || busy;
  return (
    <FieldGroup name={name} legend={def.label} {...(hint ? { hint } : {})}>
      <Box className="os-image-field" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
        {file !== null && shown?.file === file && (
          <Box
            component="img"
            src={shown.url}
            alt=""
            sx={{
              display: 'block',
              maxWidth: '10rem',
              maxHeight: '7.5rem',
              mr: 0.5,
              objectFit: 'contain',
              border: '1px solid',
              borderColor: 'divider',
              borderRadius: '10px',
            }}
          />
        )}
        {/* The browser's own file input, unseen: its label is the button, and it keeps the keyboard. */}
        {/* biome-ignore lint/a11y/useValidAriaRole: none, over MUI's `button`; the label's input is the control. */}
        <Button
          component="label"
          role={undefined}
          tabIndex={-1}
          disabled={off}
          sx={{
            '&:focus-within': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: '2px' },
            position: 'relative',
          }}
        >
          {t('ui.form.image_choose')}
          <input
            ref={input}
            type="file"
            accept={PICTURES}
            disabled={off}
            className="visually-hidden"
            onChange={(event) => {
              const picked = event.target.files?.[0];
              if (picked) void upload(picked);
            }}
          />
        </Button>
        {file !== null && (
          <Button
            disabled={off}
            onClick={() => {
              setRefusal(null);
              onChange(null);
              input.current?.focus(); // the button goes with the picture
            }}
          >
            {t('ui.form.image_remove')}
          </Button>
        )}
      </Box>
      {refusal && (
        <FormHelperText error role="alert" className="os-image-error">
          {refusal}
        </FormHelperText>
      )}
    </FieldGroup>
  );
}
