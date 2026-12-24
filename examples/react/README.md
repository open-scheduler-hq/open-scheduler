# React example

`@open-scheduler/react` in a small Vite app: sign in to the demo host, pick a workspace and a day, see the timeline,
and book from a dialog with the booking form.

## Run it

From the repository's root, in two terminals:

```sh
just demo         # the demo host on http://127.0.0.1:8000, with fresh sample data
just react-demo   # this app on http://127.0.0.1:5173
```

Open http://127.0.0.1:5173 and sign in as Alice. Vite's dev server sends `/scheduler` (the API) and `/demo` (the
demo's sign-in) on to the demo host, so the demo's session cookie works at the app's origin. To use a demo host
elsewhere, set `OS_DEMO_URL`, e.g. `OS_DEMO_URL=http://127.0.0.1:8001 just react-demo`.

The demo's sign-in is not secure: anyone who can open the page can sign in as anyone. A real app signs its users in
its own way; the components only need the API to know who's asking (cookies, or `getHeaders` for a token).

## Walk-through

1. **Sign in** (`src/demo.ts`): `GET /demo/session` lists the demo's users, and `POST /demo/login` signs one in.
2. **Workspaces:** `GET /scheduler/v1/workspaces?include=actions` lists the workspaces the user may see, with what
   they may do in each. Those they may book in come first; "New booking" shows only there.
3. **The timeline** (`src/App.tsx`):

   ```tsx
   <Timeline
     key={workspace.id}
     className="timeline"
     apiBase="/scheduler"
     workspace={workspace.id}
     locale={navigator.language}
     theme="auto"
     view={view}
     date={day}
     onViewChange={(event) => {
       const { view, date } = event.detail;
       setView(view);
       setDay((picked) => (samePeriod(view, date, picked) ? picked : date));
     }}
   />
   ```

   The props are the element's attributes in camelCase: `date` follows the day picker, and `onViewChange` (the
   element's `os-view-change`) moves the picker when the toolbar's Back, Forward or Today moves the timeline. The
   event's `date` is the first day on screen, and its `start` and `end` are the whole period: the example keeps a
   picked day that is in it, and a new booking starts on that day. It keeps the view too: `view` comes back to the
   element with the next render, and without it the element would go back to its default, the month.
   `locale` takes the browser's language tag, so `en-US` weeks start on Sunday and `de` or `en-GB` weeks on Monday.
   `theme="auto"` follows the system's light or dark mode. Bookings that change elsewhere show up by themselves
   (`live` is on unless set to `false`).
4. **New booking:** the button opens a `<dialog>` with the form:

   ```tsx
   <BookingForm
     apiBase="/scheduler"
     workspace={workspace.id}
     start={`${day}T09:00`}
     onBookingSaved={() => { setBooking(false); setStatus('Saved'); }}
     onClose={() => setBooking(false)}
   />
   ```

   `onBookingSaved` closes the dialog and says "Saved"; the timeline hears of the new booking through its live
   stream. `onClose` is the form's Close button or Escape.

## Outside this repository

Copy the folder, and in `package.json` replace `workspace:*` with the version of `@open-scheduler/react` you use.
Bryntum's Community packages (`@bryntum/core-community`, `@bryntum/grid-community`,
`@bryntum/scheduler-community`) are its peer dependencies; add `@bryntum/calendar-community` for `<Calendar>` from
`@open-scheduler/react/calendar`.
