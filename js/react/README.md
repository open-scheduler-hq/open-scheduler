# @open-scheduler/react

React components for [Open Scheduler](https://github.com/open-scheduler-hq/open-scheduler): thin wrappers around the
web components of `@open-scheduler/elements`.

| Component     | Element             | Import from                                                            |
| ------------- | ------------------- | ---------------------------------------------------------------------- |
| `Timeline`    | `<os-timeline>`     | `@open-scheduler/react`                                                |
| `BookingList` | `<os-list>`         | `@open-scheduler/react`                                                |
| `BookingForm` | `<os-booking-form>` | `@open-scheduler/react`                                                |
| `Calendar`    | `<os-calendar>`     | `@open-scheduler/react/calendar` (needs `@bryntum/calendar-community`) |

## Install

```sh
npm install @open-scheduler/react @open-scheduler/elements \
  @bryntum/core-community @bryntum/grid-community @bryntum/scheduler-community
# for <Calendar>:
npm install @bryntum/calendar-community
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
- **Properties** take objects: `registry`, `getHeaders` and `filter`; also `groupBy` on `Timeline`; `draft`,
  `context` and `readOnly` on `BookingForm`.
- **Events:** `on<Name>` hears `os-<name>`: `onBookingSaved` hears `os-booking-saved`, `onViewChange` hears
  `os-view-change`, `onClose` hears the form's `os-close`. Each gets the `CustomEvent`, its `detail` typed. A new
  callback on each render is fine: the element keeps one listener and calls the latest.
- **`ref`** is the element, for its methods and properties.
- **`id`, `className` and `style`** go on the element. Give a view a height, as you would the element.

## Server rendering

The components render the bare tag (`<os-timeline></os-timeline>`) on the server and in the first client render, so
hydration matches. In the browser they then set the attributes, properties and listeners, and import the elements,
which need a browser. Each module starts with `'use client'`, for the Next.js App Router and other React Server
Components frameworks.

## Example

`examples/react` in the repository: a Vite app against the demo host, with a timeline and a "New booking" form.

MIT licensed.
