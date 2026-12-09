/**
 * The approvals inbox's read (M5 spec §12.1): the workspace's requests, which no time window bounds, page by page up
 * to a limit, with what the user may do with each and the names of the people on them; or, with `overdue`, its loans
 * still out past their end, as the list's "Overdue" shows them (M8 part D decision 17a).
 */
import type { ApiClient } from '../api/client';
import { networkProblem, ProblemError, problemFromResponse } from '../api/problem';
import type { Booking, BookingAction, User } from '../api/types';

/** The most requests the inbox shows. */
export const INBOX_LIMIT = 1_000;
/** Requests per page. */
export const INBOX_PAGE = 200;

export interface Inbox {
  /** In the server's order, each once. */
  bookings: Booking[];
  allowed: Record<string, BookingAction[]>;
  users: User[];
  /** Whether there are requests past the limit. */
  more: boolean;
}

export interface InboxOptions {
  limit?: number;
  page?: number;
  /** The loans still out past their end instead of the requests (M8 part D decision 17a): the list's "Overdue". */
  overdue?: boolean;
}

/** Reads the workspace's requests; a page the server refuses (or that gets no answer) throws its problem. */
export async function readInbox(client: ApiClient, workspaceId: string, options: InboxOptions = {}): Promise<Inbox> {
  const limit = options.limit ?? INBOX_LIMIT;
  const page = options.page ?? INBOX_PAGE;
  const bookings = new Map<string, Booking>();
  const allowed: Record<string, BookingAction[]> = {};
  const users = new Map<string, User>();
  let cursor: string | null = null;
  let more = false;
  do {
    const size = Math.min(page, limit - bookings.size);
    let answer: Awaited<ReturnType<typeof listPage>>;
    try {
      answer = await listPage(client, workspaceId, size, cursor, options.overdue === true);
    } catch (error) {
      throw new ProblemError(networkProblem(error));
    }
    if (!answer.data) throw new ProblemError(problemFromResponse(answer.response, answer.error));
    for (const booking of answer.data.items) {
      // A booking a moved page boundary lists twice keeps its later copy, in its first place.
      if (bookings.has(booking.id) || bookings.size < limit) bookings.set(booking.id, booking);
      else more = true;
    }
    for (const [id, actions] of Object.entries(answer.data.allowed ?? {})) allowed[id] = [...actions];
    for (const user of answer.data.users ?? []) users.set(user.id, user);
    cursor = answer.data.next_cursor ?? null;
  } while (cursor !== null && bookings.size < limit);
  if (cursor !== null) more = true;
  for (const id of Object.keys(allowed)) if (!bookings.has(id)) delete allowed[id];
  return { bookings: [...bookings.values()], allowed, users: [...users.values()], more };
}

function listPage(client: ApiClient, workspaceId: string, limit: number, cursor: string | null, overdue: boolean) {
  return client.GET('/v1/bookings', {
    params: {
      query: {
        workspace_id: workspaceId,
        ...(overdue ? { overdue: true } : { status: ['requested' as const] }),
        include: 'allowed,users',
        limit,
        ...(cursor === null ? {} : { cursor }),
      },
    },
  });
}
