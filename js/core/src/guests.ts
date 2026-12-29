/**
 * Somebody without an account whose booking a plugin made (a visitor who came through a booking link): the library's own
 * id stands for them, and no directory has a name for it. The views call each of them a visitor (`ui.visitor`).
 */
const PREFIX = 'open-scheduler:guest:';

export function isGuest(id: string | null | undefined): boolean {
  return id?.startsWith(PREFIX) ?? false;
}
