/**
 * A booking type's approval stages (M8 spec §3.1): at most five, in order, each with a name and who approves it: a
 * permission of the role model or a field of the organization's resource types that names users and groups
 * (`principals`) or a resource, such as a person's manager. A stored stage keeps its key (bookings and the history
 * name it); a new one gets a key made from its name. A stored permission or field the editor doesn't know shows "As
 * saved" and is sent back as it was.
 *
 * The form holds them as `approval_stages.<i>.origin|label|by|permission|field`; `stagesOf` reads them back.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import type { Schemas } from '@open-scheduler/core';
import { useRef, useState } from 'react';
import { unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { PartActions } from '../ui/actions';
import { Field, FieldGroup, SelectField } from '../ui/field';
import { Notice } from '../ui/notice';
import { Extra, RowFrame } from './editor-row';
import { permissionText } from './permissions';
import type { ResourceFieldChoice } from './rules-editor';

type Stage = Schemas['ApprovalStageIn'];
type By = 'permission' | 'field';

export const MAX_STAGES = 5;
const DEFAULT_PERMISSION = 'booking.approve';
const KEY = /^[a-z][a-z0-9_]{0,63}$/;
/** The types of field the server lets a stage name. */
const NAMING: readonly string[] = ['principals', 'resource'];

interface Row {
  /** React's key. */
  id: number;
  /** Its index among the stored stages, or null for a new one. */
  origin: number | null;
  by: By;
}

function byOf(stage: Stage): By {
  return 'field' in stage.approvers ? 'field' : 'permission';
}

/** A key made from `label` (`Head of Lab` → `head_of_lab`), unlike every key of `taken`. */
export function stageKey(label: string, taken: ReadonlySet<string>): string {
  const made = label
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[^a-z]+/, '')
    .replace(/_+$/, '')
    .slice(0, 60);
  const base = KEY.test(made) ? made : 'stage';
  if (!taken.has(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    if (!taken.has(`${base}_${suffix}`)) return `${base}_${suffix}`;
  }
}

/** The stages `data` holds under `name`, in order; stored ones keep their keys. */
export function stagesOf(data: FormData, name: string, stored: readonly Stage[]): Stage[] {
  const text = (key: string) => String(data.get(key) ?? '').trim();
  const read: { origin: Stage | undefined; label: string; approvers: Stage['approvers'] }[] = [];
  for (let index = 0; data.has(`${name}.${index}.by`); index += 1) {
    const at = `${name}.${index}`;
    const origin = text(`${at}.origin`);
    const approvers =
      text(`${at}.by`) === 'field' ? { field: text(`${at}.field`) } : { permission: text(`${at}.permission`) };
    read.push({ origin: origin === '' ? undefined : stored[Number(origin)], label: text(`${at}.label`), approvers });
  }
  const taken = new Set(read.flatMap((stage) => (stage.origin ? [stage.origin.key] : [])));
  return read.map((stage) => {
    const key = stage.origin?.key ?? stageKey(stage.label, taken);
    taken.add(key);
    return { key, label: stage.label, approvers: stage.approvers };
  });
}

/** Whether `a` and `b` are the same stages in the same order. */
export function sameStages(a: readonly Stage[], b: readonly Stage[]): boolean {
  const plain = (stages: readonly Stage[]) =>
    JSON.stringify(
      stages.map((stage) => [
        stage.key,
        stage.label,
        'field' in stage.approvers ? ['field', stage.approvers.field] : ['permission', stage.approvers.permission],
      ]),
    );
  return plain(a) === plain(b);
}

function usePermissions() {
  const { library } = useClients();
  return useApi((signal) => unwrap(library.GET('/v1/roles/permissions', { signal })), [library]);
}

export function ApprovalStagesEditor(props: {
  name: string;
  defaultValue: readonly Stage[];
  /** The organization's resource types' fields; those that name someone are offered. */
  resourceFields: readonly ResourceFieldChoice[];
  /** Whether the type is private (decision 25's warning). */
  privateType: boolean;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const permissions = usePermissions();
  const next = useRef(props.defaultValue.length);
  const [rows, setRows] = useState<Row[]>(() =>
    props.defaultValue.map((stage, index) => ({ id: index, origin: index, by: byOf(stage) })),
  );
  const fields = [
    ...new Map(
      props.resourceFields.filter((field) => NAMING.includes(field.type)).map((field) => [field.key, field]),
    ).values(),
  ];
  const move = (index: number, by: number) =>
    setRows((before) => {
      const after = [...before];
      const [row] = after.splice(index, 1);
      if (row) after.splice(index + by, 0, row);
      return after;
    });
  const update = (id: number, by: By) =>
    setRows((before) => before.map((row) => (row.id === id ? { ...row, by } : row)));
  const asSaved = (value: string) => t('app.stages.asSaved', { value });

  return (
    <FieldGroup name={props.name} legend={t('app.stages.title')} hint={t('app.stages.hint')}>
      {props.privateType && rows.some((row) => row.by === 'field') && (
        <Box role="note" sx={{ mb: 1.5 }}>
          <Notice kind="warning">{t('app.stages.privateWarning')}</Notice>
        </Box>
      )}
      {rows.map((row, index) => {
        const at = `${props.name}.${index}`;
        const stored = row.origin === null ? undefined : props.defaultValue[row.origin];
        const storedField = stored && 'field' in stored.approvers ? stored.approvers.field : null;
        const storedPermission = stored && 'permission' in stored.approvers ? stored.approvers.permission : null;
        const permissionOptions = (permissions.data ?? []).map((permission) => ({
          value: permission.name,
          label: permissionText(t, permission).label,
        }));
        // The stored value is always an option, so the select's value stays put while the lists load (part A's I1).
        if (storedPermission && !permissionOptions.some((option) => option.value === storedPermission)) {
          permissionOptions.unshift({ value: storedPermission, label: asSaved(storedPermission) });
        }
        if (!storedPermission && !permissionOptions.some((option) => option.value === DEFAULT_PERMISSION)) {
          permissionOptions.unshift({ value: DEFAULT_PERMISSION, label: t(`app.permission.${DEFAULT_PERMISSION}`) });
        }
        const fieldOptions = fields.map((field) => ({ value: field.key, label: field.label || field.key }));
        if (storedField && !fieldOptions.some((option) => option.value === storedField)) {
          fieldOptions.unshift({ value: storedField, label: asSaved(storedField) });
        }
        if (fieldOptions.length === 0) fieldOptions.push({ value: '', label: t('app.stages.noFields') });
        return (
          <RowFrame key={row.id}>
            <legend>{t('app.stages.stage', { index: index + 1 })}</legend>
            <input type="hidden" name={`${at}.origin`} value={row.origin ?? ''} />
            <Field
              name={`${at}.label`}
              label={t('app.stages.name')}
              required
              maxLength={100}
              autoComplete="off"
              defaultValue={stored?.label ?? ''}
              disabled={props.disabled}
            />
            <SelectField
              name={`${at}.by`}
              label={t('app.stages.by')}
              options={[
                { value: 'permission', label: t('app.stages.byPermission') },
                { value: 'field', label: t('app.stages.byField') },
              ]}
              value={row.by}
              onChange={(value) => update(row.id, value === 'field' ? 'field' : 'permission')}
              disabled={props.disabled}
            />
            <Extra hidden={row.by !== 'permission'}>
              <SelectField
                name={`${at}.permission`}
                label={t('app.stages.permission')}
                options={permissionOptions}
                defaultValue={storedPermission ?? DEFAULT_PERMISSION}
                disabled={props.disabled}
              />
            </Extra>
            <Extra hidden={row.by !== 'field'}>
              <SelectField
                name={`${at}.field`}
                label={t('app.stages.field')}
                hint={t('app.stages.fieldHint')}
                options={fieldOptions}
                defaultValue={storedField ?? fieldOptions[0]?.value}
                disabled={props.disabled}
              />
            </Extra>
            <PartActions>
              <Button disabled={props.disabled || index === 0} onClick={() => move(index, -1)}>
                {t('app.stages.up')}
              </Button>
              <Button disabled={props.disabled || index === rows.length - 1} onClick={() => move(index, 1)}>
                {t('app.stages.down')}
              </Button>
              <Button
                disabled={props.disabled}
                onClick={() => setRows((before) => before.filter((item) => item.id !== row.id))}
              >
                {t('app.stages.remove')}
              </Button>
            </PartActions>
          </RowFrame>
        );
      })}
      <Button
        disabled={props.disabled || rows.length >= MAX_STAGES}
        onClick={() => {
          const id = next.current;
          next.current += 1;
          setRows((before) => [...before, { id, origin: null, by: 'permission' }]);
        }}
      >
        {t('app.stages.add')}
      </Button>
    </FieldGroup>
  );
}
