/**
 * Today's date in a workspace's zone (M8 part G decision 16), as `YYYY-MM-DD`, moving on at that zone's midnight so
 * an open Today view turns over by itself. Null until the workspace (and so its zone) is known.
 */
import { useEffect, useState } from 'react';

/** The date `now` is in `zone` (the browser's own zone for an unknown one). */
export function dateIn(zone: string, now: Date = new Date()): string {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
  } catch {
    format = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' });
  }
  const parts = Object.fromEntries(format.formatToParts(now).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Checked once a minute: a zone's midnight is no whole hour away everywhere (Nepal, Chatham). */
const TICK_MS = 60_000;

export function useWorkspaceToday(zone: string | null): string | null {
  const [today, setToday] = useState(() => (zone ? dateIn(zone) : null));
  useEffect(() => {
    if (!zone) return;
    setToday(dateIn(zone));
    const timer = window.setInterval(() => setToday(dateIn(zone)), TICK_MS);
    return () => window.clearInterval(timer);
  }, [zone]);
  return zone ? today : null;
}
