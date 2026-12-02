/**
 * Putting the server's times on a booking's event, past Bryntum's scheduling engine (docs/bryntum.md, "Setting an
 * event's times").
 */

/** What `putTimes` uses of a Bryntum project. */
export interface Committing {
  commitAsync(): Promise<unknown>;
}

/** What `putTimes` uses of a Bryntum event. */
export interface Timed {
  setStartDate(date: Date, keepDuration?: boolean): unknown;
  setEndDate(date: Date, keepDuration?: boolean): unknown;
}

/**
 * Gives `event` the times `start` and `end`. A change Bryntum just made to the event itself (the editor's fields, a
 * drop, a resize) commits first: until then the engine holds it as pending, and would mix it with these times, e.g.
 * keep the editor's duration and so end a day type's booking on its last day. Then each time goes on by itself, the
 * other one staying where it is: a start set alone would otherwise take the end along.
 */
export async function putTimes(project: Committing, event: Timed, start: Date, end: Date): Promise<void> {
  await project.commitAsync();
  event.setStartDate(start, false);
  event.setEndDate(end, false);
  await project.commitAsync();
}
