/**
 * For after a write that may change what the person may see or do themself: a role given, taken or changed, a group's
 * members, a workspace. The administration's sections and the navigation read it again, not only the page it was on.
 */
import { useShell } from '../products/shell-data';
import { useAdminAccess } from './layout';

export function useRightsChanged(): () => void {
  const access = useAdminAccess();
  const shell = useShell();
  return () => {
    access.reread();
    shell?.reload();
  };
}
