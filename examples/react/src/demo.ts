/**
 * The demo host's sign-in (examples/fastapi), which is not secure: anyone who can open the page can sign in as anyone.
 * A real app signs its users in its own way; the components only need the API to know who's asking.
 */
export interface DemoUser {
  id: string;
  display_name: string;
}

export interface Session {
  /** Who's signed in, if anyone. */
  user: DemoUser | null;
  /** Whom the demo lets you sign in as. */
  users: DemoUser[];
}

export interface Workspace {
  id: string;
  name: string;
  /** The zone the timeline shows the workspace in. */
  timeZone: string;
  /** Whether the user may book here; elsewhere they may only look. */
  book: boolean;
}

async function ok(response: Response): Promise<Response> {
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
  return response;
}

export async function readSession(): Promise<Session> {
  return (await ok(await fetch('/demo/session'))).json() as Promise<Session>;
}

export async function signIn(user: string): Promise<void> {
  await ok(
    await fetch('/demo/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user }),
    }),
  );
}

export async function signOut(): Promise<void> {
  await ok(await fetch('/demo/logout', { method: 'POST' }));
}

/** The workspaces the user may see; with `include=actions`, the API says what they may do in each. */
export async function readWorkspaces(): Promise<Workspace[]> {
  const response = await ok(await fetch('/scheduler/v1/workspaces?include=actions&limit=100'));
  const page = (await response.json()) as {
    items: { id: string; name: string; time_zone: string }[];
    actions?: Record<string, string[]>;
  };
  return page.items.map(({ id, name, time_zone }) => ({
    id,
    name,
    timeZone: time_zone,
    book: (page.actions?.[id] ?? []).includes('book'),
  }));
}
