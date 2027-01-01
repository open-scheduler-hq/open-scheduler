import { createTranslator } from '@open-scheduler/core';
import type { Batch } from '../src/gantt/queue';
import type { GanttLink, GanttTask } from '../src/gantt/types';

export const english = createTranslator('en-GB');
export const german = createTranslator('de');

export function task(id: string, more: Partial<GanttTask> = {}): GanttTask {
  return {
    id,
    parentId: null,
    name: id.toUpperCase(),
    milestone: false,
    group: false,
    start: '2027-03-01',
    end: '2027-03-06',
    duration: 5,
    progress: 0,
    critical: false,
    late: false,
    parked: false,
    editable: true,
    color: null,
    deadline: null,
    ...more,
  };
}

export function link(id: string, source: string, target: string, more: Partial<GanttLink> = {}): GanttLink {
  return { id, source, target, type: 'fs', lag: 0, broken: false, ...more };
}

export function batch(more: Partial<Batch> = {}): Batch {
  return {
    tasks: new Map(),
    links: new Map(),
    deletedTasks: new Set(),
    deletedLinks: new Set(),
    settled: new Map(),
    look: false,
    ...more,
  };
}

export const byId = <T extends { id: string }>(...all: T[]) => new Map(all.map((one) => [one.id, one]));

/** `text` without the spaces some releases of `Intl` put around a range's dash, and others don't. */
export const close = (text: string): string => text.replace(/\s–\s/g, '–');
