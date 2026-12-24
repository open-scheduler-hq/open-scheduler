import { BookingForm, Timeline, type TimelineProps } from '@open-scheduler/react';
import { useEffect, useState } from 'react';
import { type DemoUser, readSession, readWorkspaces, type Session, signIn, signOut, type Workspace } from './demo';

const API = '/scheduler';

/** A day as `YYYY-MM-DD` in the browser's zone: what a date input and the timeline's `date` take. */
function isoDay(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

type View = NonNullable<TimelineProps['view']>;

/** The day `time` falls on in `zone`, as the date input takes it: `YYYY-MM-DD`. */
function dayIn(zone: string, time: Date): string {
  const parts = new Intl.DateTimeFormat('en', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const part = Object.fromEntries(parts.formatToParts(time).map(({ type, value }) => [type, value]));
  return `${part.year}-${part.month}-${part.day}`;
}

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [problem, setProblem] = useState('');

  async function load(): Promise<void> {
    try {
      setSession(await readSession());
      setProblem('');
    } catch {
      setProblem('The demo host can’t be reached. Start it with: just demo');
    }
  }

  useEffect(() => {
    void load();
  }, []);

  return (
    <>
      <p className="banner">
        <strong>Demo login: not secure.</strong> Anyone who can open this page can sign in as any user.
      </p>
      {problem && <p role="alert">{problem}</p>}
      {session?.user ? (
        <Planner
          user={session.user}
          onSignOut={async () => {
            await signOut();
            await load();
          }}
          onSignedOut={load}
        />
      ) : (
        session && (
          <main>
            <h2>Sign in as</h2>
            <div className="users">
              {session.users.map((user) => (
                <button
                  key={user.id}
                  type="button"
                  onClick={async () => {
                    await signIn(user.id);
                    await load();
                  }}
                >
                  {user.display_name}
                </button>
              ))}
            </div>
          </main>
        )
      )}
    </>
  );
}

interface PlannerProps {
  user: DemoUser;
  onSignOut: () => void;
  /** The API said nobody is signed in any more, e.g. after the demo host restarted. */
  onSignedOut: () => void;
}

/** A workspace and a day on the timeline, and a dialog to book in. */
function Planner({ user, onSignOut, onSignedOut }: PlannerProps) {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspaceId, setWorkspaceId] = useState('');
  const [day, setDay] = useState(() => isoDay(new Date()));
  const [view, setView] = useState<View>('month');
  const [booking, setBooking] = useState(false);
  const [status, setStatus] = useState('');

  useEffect(() => {
    let current = true;
    readWorkspaces().then(
      (found) => {
        if (!current) return;
        // The workspaces the user may book in come first.
        const ordered = [...found.filter((w) => w.book), ...found.filter((w) => !w.book)];
        setWorkspaces(ordered);
        setWorkspaceId(ordered[0]?.id ?? '');
      },
      () => current && setStatus('The workspaces couldn’t be read.'),
    );
    return () => {
      current = false;
    };
  }, []);

  const workspace = workspaces.find((w) => w.id === workspaceId);

  return (
    <>
      <header>
        <h1>Open Scheduler in React</h1>
        <label>
          Workspace
          <select value={workspaceId} onChange={(event) => setWorkspaceId(event.target.value)}>
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.book ? w.name : `${w.name} (view only)`}
              </option>
            ))}
          </select>
        </label>
        <label>
          Day
          <input
            type="date"
            value={day}
            required
            onChange={(event) => event.target.value && setDay(event.target.value)}
          />
        </label>
        {workspace?.book && (
          <button type="button" onClick={() => setBooking(true)}>
            New booking
          </button>
        )}
        <span>Signed in as {user.display_name}</span>
        <button type="button" onClick={onSignOut}>
          Sign out
        </button>
      </header>
      <main>
        <p className="status" role="status">
          {status}
        </p>
        {workspace && (
          <Timeline
            key={workspace.id}
            className="timeline"
            apiBase={API}
            workspace={workspace.id}
            locale={navigator.language}
            theme="auto"
            view={view}
            date={day}
            // The toolbar's view picker, Back, Forward and Today move the view and the day too. `date` is the first day
            // on screen, `start` and `end` the whole period: a day in it stays as picked, and a new booking starts on it.
            onViewChange={(event) => {
              const { view, date, start, end } = event.detail;
              const [first, next] = [dayIn(workspace.timeZone, start), dayIn(workspace.timeZone, end)];
              setView(view);
              setDay((picked) => (picked >= first && picked < next ? picked : date));
            }}
            onError={(event) => {
              if (event.detail.problem.status === 401) onSignedOut();
              else setStatus(event.detail.message);
            }}
          />
        )}
      </main>
      {booking && workspace && (
        <dialog
          aria-label="New booking"
          ref={(node) => {
            if (node && !node.open) node.showModal();
          }}
          onClose={() => setBooking(false)}
        >
          <BookingForm
            apiBase={API}
            workspace={workspace.id}
            locale={navigator.language}
            theme="auto"
            // A new booking starts at 9 on the day picked (the type's grid may round it, e.g. to the day).
            start={`${day}T09:00`}
            onBookingSaved={() => {
              setBooking(false);
              setStatus('Saved');
            }}
            onClose={() => setBooking(false)}
          />
        </dialog>
      )}
    </>
  );
}
