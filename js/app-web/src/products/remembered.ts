/**
 * Small things the browser keeps per person and organization (M10 spec §2.4, §8.1): the product they used last, under
 * `os.product.<user>.<org>`, and whether they put the setup checklist away, under `os.checklist.<user>.<org>`. And one
 * for all their organizations: whether they collapsed the sidebar, under `os.sidebar.<user>`. None is a secret; a
 * storage that throws (private modes, a full quota) keeps nothing.
 */
import { browserStorage } from '../pages/remembered-view';

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;

export { browserStorage };

function read(storage: Storage | null, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(storage: Storage | null, key: string, value: string): void {
  try {
    storage?.setItem(key, value);
  } catch {
    // Not kept: the next visit starts as the first did.
  }
}

/** The product the person used last in the organization, if it's one of `shown`. */
export function readRememberedProduct(
  storage: Storage | null,
  user: string,
  organization: string,
  shown: readonly string[],
): string | null {
  const stored = read(storage, `os.product.${user}.${organization}`);
  return shown.find((product) => product === stored) ?? null;
}

export function rememberProduct(storage: Storage | null, user: string, organization: string, product: string): void {
  write(storage, `os.product.${user}.${organization}`, product);
}

export function checklistDismissed(storage: Storage | null, user: string, organization: string): boolean {
  return read(storage, `os.checklist.${user}.${organization}`) === 'dismissed';
}

export function dismissChecklist(storage: Storage | null, user: string, organization: string): void {
  write(storage, `os.checklist.${user}.${organization}`, 'dismissed');
}

export function sidebarCollapsed(storage: Storage | null, user: string): boolean {
  return read(storage, `os.sidebar.${user}`) === 'collapsed';
}

export function rememberSidebar(storage: Storage | null, user: string, collapsed: boolean): void {
  write(storage, `os.sidebar.${user}`, collapsed ? 'collapsed' : 'expanded');
}
