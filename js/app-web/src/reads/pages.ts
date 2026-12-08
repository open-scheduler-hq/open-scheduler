/** Reading every page of a library list by following `next_cursor`, up to `limit` pages (a guard, not a goal). */
export interface CursorPage<T> {
  items: T[];
  next_cursor?: string | null;
}

export const MAX_PAGES = 50;

export async function readAll<T>(
  page: (cursor: string | null) => Promise<CursorPage<T>>,
  limit: number = MAX_PAGES,
): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | null = null;
  for (let read = 0; read < limit; read += 1) {
    const found: CursorPage<T> = await page(cursor);
    items.push(...found.items);
    cursor = found.next_cursor ?? null;
    if (cursor === null) break;
  }
  return items;
}
