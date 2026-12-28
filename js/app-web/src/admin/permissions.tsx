/**
 * The permissions a role gives: core's with a name and a sentence each, then each plugin's
 * under its plugin, named by its text `<plugin>.permission.<rest>` when the plugin has one, else by the permission's
 * name. One field of the form (`permissions`), so a refusal of any of them shows at the group.
 */
import type { Schemas } from '@open-scheduler/core';
import { useI18n } from '../i18n/provider';
import { keyOrText, pluginText } from '../plugins/load';
import { FieldGroup } from '../ui/field';
import { FormColumns, FormPart } from '../ui/form-columns';
import { ADMINISTER } from './administrators';
import { ChoiceLine, ChoiceList } from './choices';
import { RowFrame } from './editor-row';

export type PermissionOut = Schemas['PermissionOut'];

/** The core's permissions, which have texts of the app's. */
export const CORE_PERMISSIONS: readonly string[] = [
  'tenant.admin',
  'workspace.view',
  'workspace.admin',
  'booking.book_own',
  'booking.book_any',
  'booking.approve',
  'booking.self_approve',
  'booking.view_private',
  'booking.override_rules',
  'booking.handover',
];

export interface PermissionGroup {
  /** null: the core's. */
  plugin: string | null;
  permissions: PermissionOut[];
}

/** Core's permissions first, then each plugin's, in the order the library lists them. */
export function permissionGroups(permissions: readonly PermissionOut[]): PermissionGroup[] {
  const groups: PermissionGroup[] = [];
  for (const permission of permissions) {
    const plugin = permission.plugin ?? null;
    let group = groups.find((item) => item.plugin === plugin);
    if (!group) {
      group = { plugin, permissions: [] };
      if (plugin === null) groups.unshift(group);
      else groups.push(group);
    }
    group.permissions.push(permission);
  }
  return groups;
}

/** A permission's name and sentence (none for a plugin's without its text). */
export function permissionText(
  t: (key: string) => string,
  permission: Pick<PermissionOut, 'name' | 'plugin'>,
): { label: string; hint: string | null } {
  if (!permission.plugin && CORE_PERMISSIONS.includes(permission.name)) {
    return { label: t(`app.permission.${permission.name}`), hint: t(`app.permission.${permission.name}.hint`) };
  }
  const plugin = permission.plugin ?? '';
  const rest =
    plugin && permission.name.startsWith(`${plugin}.`) ? permission.name.slice(plugin.length + 1) : permission.name;
  const key = `${plugin}.permission.${rest}`;
  const label = plugin ? keyOrText(t, key, permission.name) : permission.name;
  const hint = plugin ? keyOrText(t, `${key}.hint`, '') : '';
  return { label, hint: hint || null };
}

/** The permissions that hold only for the whole organization: a role given in one workspace doesn't give them. */
const ORGANIZATION_ONLY: ReadonlySet<string> = new Set([
  ADMINISTER,
  'products.people_manage',
  'products.people_invite',
  'products.location_manage',
  'products.directory_search',
  'products.catalogue_manage',
]);
/** `booking_type.manage:<kind>`: the booking types of one kind, which the library doesn't list as a permission. */
const KIND_SCOPE = 'booking_type.manage:';

/**
 * What `role` allows whoever gets it for the whole organization (`everywhere`) or in one workspace; for the whole
 * organization also what it doesn't, as a role called "Admin" may not administer it.
 */
export function roleAllows(
  t: (key: string, params?: Record<string, string>) => string,
  role: { permissions: readonly string[] },
  everywhere: boolean,
): string {
  const held = new Set(role.permissions);
  if (everywhere && CORE_PERMISSIONS.every((name) => held.has(name))) return t('app.assignments.allowsEverything');
  const labels = role.permissions
    .filter((name) => everywhere || !ORGANIZATION_ONLY.has(name))
    .map((name) => {
      if (name.startsWith(KIND_SCOPE)) return t('app.permission.someTypes');
      const plugin = CORE_PERMISSIONS.includes(name) ? null : (name.split('.')[0] ?? null);
      return permissionText(t, { name, plugin }).label;
    });
  const allows =
    labels.length > 0
      ? t('app.assignments.allows', { list: [...new Set(labels)].join(' · ') })
      : t('app.assignments.allowsNothing');
  if (!everywhere || held.has(ADMINISTER)) return allows;
  const locations = held.has('products.location_manage');
  return `${allows} ${t(locations ? 'app.assignments.notMembers' : 'app.assignments.notOrganization')}`;
}

/** The core's in the first column where there is room for two, the plugins' in the second. */
export function PermissionBoxes(props: { permissions: readonly PermissionOut[]; defaultValues: readonly string[] }) {
  const { t } = useI18n();
  const [first, ...rest] = permissionGroups(props.permissions);
  const frame = (group: PermissionGroup) => (
    <RowFrame key={group.plugin ?? ''}>
      <legend>{group.plugin ? pluginText(t, group.plugin).name : t('app.roles.corePermissions')}</legend>
      <ChoiceList>
        {group.permissions.map((permission) => {
          const text = permissionText(t, permission);
          return (
            <ChoiceLine
              key={permission.name}
              kind="checkbox"
              name="permissions"
              value={permission.name}
              label={text.label}
              hint={text.hint ?? undefined}
              defaultChecked={props.defaultValues.includes(permission.name)}
            />
          );
        })}
      </ChoiceList>
    </RowFrame>
  );
  return (
    <FieldGroup name="permissions" legend={t('app.roles.permissions')}>
      <FormColumns>
        {first && <FormPart>{frame(first)}</FormPart>}
        {rest.length > 0 && <FormPart>{rest.map(frame)}</FormPart>}
      </FormColumns>
    </FieldGroup>
  );
}
