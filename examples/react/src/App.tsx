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

/**
 * Whether `day` is in the period of `view` that the timeline names by `date`, its first day (`os-view-change`): the
 * same year, month or day, or the 7 days of the week from `date`. Both are `YYYY-MM-DD` in the timeline's zone.
 */
function samePeriod(view: View, date: string, day: string): boolean {
  if (view === 'year') return date.slice(0, 4) === day.slice(0, 4);
  if (view === 'month') return date.slice(0, 7) === day.slice(0, 7);
  if (view === 'day') return date === day;
  const days = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86_400_000);
  return days >= 0 && days < 7;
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
            // The toolbar's view picker, Back, Forward and Today move the view and the day too. The timeline names its
            // period by the period's first day, so a day in the period stays as picked: a new booking starts on it.
            onViewChange={(event) => {
              const { view, date } = event.detail;
              setView(view);
              setDay((picked) => (samePeriod(view, date, picked) ? picked : date));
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
