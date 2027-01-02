# @open-scheduler/react

React components for [Open Scheduler](https://github.com/open-scheduler-hq/open-scheduler): thin wrappers around the
web components of `@open-scheduler/elements`.

| Component     | Element             | Import from                                                            |
| ------------- | ------------------- | ---------------------------------------------------------------------- |
| `Timeline`    | `<os-timeline>`     | `@open-scheduler/react`                                                |
| `BookingList` | `<os-list>`         | `@open-scheduler/react`                                                |
| `BookingForm` | `<os-booking-form>` | `@open-scheduler/react`                                                |
| `Calendar`    | `<os-calendar>`     | `@open-scheduler/react/calendar` (needs `@bryntum/calendar-community`) |
| `Gantt`       | `<os-gantt>`        | `@open-scheduler/react/gantt` (needs `@bryntum/gantt-community`)       |

## Install

```sh
npm install @open-scheduler/react \
  @bryntum/core-community @bryntum/grid-community @bryntum/scheduler-community
# for <Calendar>:
npm install @bryntum/calendar-community
# for <Gantt>:
npm install @bryntum/gantt-community
```

React 18 or newer. Bryntum's Community packages are peer dependencies, so a page has one copy of them.

## Use

```tsx
import { BookingForm, Timeline } from '@open-scheduler/react';

export function Plan({ workspace }: { workspace: string }) {
  return (
    <Timeline
      apiBase="/scheduler"
      workspace={workspace}
      locale="de"
      theme="auto"
      utilization
      onBookingSaved={(event) => console.log('saved', event.detail.booking)}
      style={{ height: 600 }}
    />
  );
}
```

- **Attributes** are the props in camelCase: `apiBase` is `api-base`, `timeZone` is `time-zone`. A value is written as
  text (`live={false}` writes `live="false"`, which the element reads as off), and a prop that goes away, or becomes
  `undefined` or `null`, removes its attribute.
- **Properties** take objects: `registry`, `getHeaders` and `filter`; also `groupBy` on `Timeline`; `draft`, `context`
  and `readOnly` on `BookingForm`; `tasks`, `links`, `periods`, `columns`, `words` and `tooltip` on `Gantt`. A property
  is set when its prop changes (`Object.is`), not on every render, so keep an object prop the same object while it means
  the same (a constant, state or `useMemo`): a new `filter` each render would apply it again and undo what the user
  picked. `getHeaders` may be a new function each render: the element gets one that calls the latest. A prop that goes
  away resets the property once; while it's `undefined` or `null`, the element keeps its own value.
- **Events:** `on<Name>` hears `os-<name>`: `onBookingSaved` hears `os-booking-saved`, `onViewChange` hears
  `os-view-change`, `onClose` hears the form's `os-close`. Each gets the `CustomEvent`, its `detail` typed. A new
  callback on each render is fine: the element keeps one listener and calls the latest.
- **Events that ask** (the Gantt chart's `onGanttPlace`, `-Link`, `-Edit`, `-Move`, `-Draw`) bring a `done` in their
  `detail`, which wants an answer. `onGanttMenu` asks for a menu of yours: call the event's `preventDefault()` if you show
  one. See [the element's guide](https://github.com/open-scheduler-hq/open-scheduler/tree/main/js/elements#os-gantt).
- **`ref`** is the element, for its methods and properties. React takes the listeners off before the element leaves the
  page: to save what is being typed in a Gantt chart even then, call `finishEditing()` of the element in the clean-up of a
  `useLayoutEffect`.
- **`id`, `className` and `style`** go on the element. Give a view a height, as you would the element.

A Gantt chart loads nothing itself: your page holds the plan, and takes each change or refuses it.

```tsx
import type { GanttTask } from '@open-scheduler/elements/gantt';
import { Gantt } from '@open-scheduler/react/gantt';
import { useMemo, useState } from 'react';

const day = (from: string, days: number) => new Date(Date.parse(from) + days * 86_400_000).toISOString().slice(0, 10);

const DIG: GanttTask = {
  ...{ id: 'dig', name: 'Dig', start: '2027-03-01', duration: 5, end: '2027-03-06', progress: 40 },
  ...{ parentId: null, milestone: false, group: false, deadline: null, color: null },
  ...{ critical: false, late: false, parked: false, editable: true },
};

export function House() {
  const [dig, setDig] = useState(DIG);
  const tasks = useMemo(() => [dig], [dig]); // the same list while nothing changed
  return (
    <Gantt
      tasks={tasks}
      zoom="day"
      onGanttPlace={({ detail }) => {
        const { start = dig.start ?? '', duration = dig.duration } = detail; // a drag gives the start only
        setDig({ ...dig, start, duration, end: day(start, duration) });
        detail.done(true);
      }}
      style={{ height: 300 }}
    />
  );
}
```

## Server rendering

The components render the bare tag (`<os-timeline></os-timeline>`) on the server and in the first client render, so
hydration matches. In the browser they then set the attributes, properties and listeners, and import the elements,
which need a browser. Each module starts with `'use client'`, for the Next.js App Router and other React Server
Components frameworks.

## Example

[`examples/react`](https://github.com/open-scheduler-hq/open-scheduler/tree/main/examples/react) in the repository: a
Vite app against the demo host, with a timeline and a "New booking" form.

MIT licensed.
