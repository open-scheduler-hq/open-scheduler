/**
 * The permissions a role gives (part G plan, decision 5): core's with a name and a sentence each, then each plugin's
 * under its plugin, named by its text `<plugin>.permission.<rest>` when the plugin has one, else by the permission's
 * name. One field of the form (`permissions`), so a refusal of any of them shows at the group.
 */
import type { Schemas } from '@open-scheduler/core';
import { useI18n } from '../i18n/provider';
import { keyOrText } from '../plugins/load';
import { FieldGroup } from '../ui/field';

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

export function PermissionBoxes(props: { permissions: readonly PermissionOut[]; defaultValues: readonly string[] }) {
  const { t } = useI18n();
  return (
    <FieldGroup name="permissions" legend={t('app.roles.permissions')} className="permission-groups">
      {permissionGroups(props.permissions).map((group) => (
        <fieldset key={group.plugin ?? ''} className="permission-group">
          <legend>{group.plugin ?? t('app.roles.corePermissions')}</legend>
          {group.permissions.map((permission) => {
            const text = permissionText(t, permission);
            return (
              <label key={permission.name} className="checkbox permission">
                <input
                  type="checkbox"
                  name="permissions"
                  value={permission.name}
                  defaultChecked={props.defaultValues.includes(permission.name)}
                />{' '}
                <span>
                  {text.label}
                  {text.hint && <span className="field-hint"> {text.hint}</span>}
                </span>
              </label>
            );
          })}
        </fieldset>
      ))}
    </FieldGroup>
  );
}
