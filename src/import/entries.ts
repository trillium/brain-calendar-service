// Turning what a calendar holds into the entries a day bead carries. Pure.
//
// An event lands on every local day (in the import's time zone) that it overlaps
// inside the window, as one metadata entry on that day's bead:
//
//   key    gcal.<source alias>.<Google event id>
//   value  compact JSON: id, calendar alias, title, start, end, and allDay/busy flags
//
// The key IS the idempotency key: a rerun writes the same key again, so an event
// is updated in place rather than duplicated, and an event that moved to another
// day leaves its old day because that day no longer wants its key.

import { createHash } from "node:crypto";
import type { BusyBlock } from "../adapters/gog/reader.js";
import type { ProviderEvent } from "../adapters/provider.js";

/** Every key this import writes starts with this; no other key is ever touched. */
export const KEY_PREFIX = "gcal.";
/** A bead metadata key must match ^[a-zA-Z_][a-zA-Z0-9_./]*$. */
const KEY_SAFE_ID = /^[A-Za-z0-9_]{1,200}$/;
/** An event longer than this is clipped to it, so one bad record cannot touch every day. */
const MAX_SPAN_DAYS = 62;

export interface DayEntry {
  readonly day: string;
  readonly key: string;
  readonly value: string;
}

export interface ImportWindow {
  /** Local dates, YYYY-MM-DD, today first. */
  readonly days: readonly string[];
  /** A UTC range wide enough to hold every one of those local days in any zone. */
  readonly from: string;
  readonly to: string;
}

const localDate = (instant: Date, timeZone: string): string =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);

const addDays = (date: string, n: number): string => {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

/** Local dates from `first` to `last` inclusive, at most MAX_SPAN_DAYS of them. */
const datesBetween = (first: string, last: string): string[] => {
  const out: string[] = [];
  for (let d = first; d <= last && out.length < MAX_SPAN_DAYS; d = addDays(d, 1)) out.push(d);
  return out;
};

export const importWindow = (now: Date, timeZone: string, daysAhead: number): ImportWindow => {
  const today = localDate(now, timeZone);
  const days = datesBetween(today, addDays(today, daysAhead));
  const last = days[days.length - 1] ?? today;
  return {
    days,
    from: `${addDays(today, -1)}T00:00:00Z`,
    to: `${addDays(last, 2)}T00:00:00Z`,
  };
};

export const entryKey = (alias: string, id: string): string => {
  const safe = KEY_SAFE_ID.test(id)
    ? id
    : `h${createHash("sha256").update(id).digest("hex").slice(0, 16)}`;
  return `${KEY_PREFIX}${alias}.${safe}`;
};

/** The local days a timed span covers: from its start to just before its end. */
const timedDays = (start: string, end: string | undefined, timeZone: string): string[] => {
  const s = new Date(start);
  const e = new Date(end ?? start);
  const lastInstant = e.getTime() > s.getTime() ? new Date(e.getTime() - 1) : s;
  return datesBetween(localDate(s, timeZone), localDate(lastInstant, timeZone));
};

/** An all-day event's end date is exclusive. */
const allDayDays = (start: string, end: string | undefined): string[] =>
  datesBetween(start, end !== undefined && end > start ? addDays(end, -1) : start);

const eventDays = (event: ProviderEvent, timeZone: string): string[] => {
  if (event.start?.dateTime !== undefined) {
    return timedDays(event.start.dateTime, event.end?.dateTime, timeZone);
  }
  if (event.start?.date !== undefined) return allDayDays(event.start.date, event.end?.date);
  return [];
};

const onDays = (
  days: readonly string[],
  inWindow: ReadonlySet<string>,
  key: string,
  value: string,
): DayEntry[] => days.filter((day) => inWindow.has(day)).map((day) => ({ day, key, value }));

export const eventEntries = (
  alias: string,
  events: readonly ProviderEvent[],
  window: ImportWindow,
  timeZone: string,
): DayEntry[] => {
  const inWindow = new Set(window.days);
  return events
    .filter((event) => event.status !== "cancelled")
    .flatMap((event) => {
      const allDay = event.start?.dateTime === undefined;
      const value = JSON.stringify({
        id: event.id,
        calendar: alias,
        title: event.summary ?? "",
        start: event.start?.dateTime ?? event.start?.date ?? "",
        end: event.end?.dateTime ?? event.end?.date ?? "",
        ...(allDay ? { allDay: true } : {}),
      });
      return onDays(eventDays(event, timeZone), inWindow, entryKey(alias, event.id), value);
    });
};

const compact = (instant: string): string =>
  new Date(instant)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");

export const busyEntries = (
  alias: string,
  blocks: readonly BusyBlock[],
  window: ImportWindow,
  timeZone: string,
): DayEntry[] => {
  const inWindow = new Set(window.days);
  return blocks.flatMap((block) => {
    const id = `busy_${compact(block.start)}_${compact(block.end)}`;
    const value = JSON.stringify({
      id,
      calendar: alias,
      title: "busy",
      start: block.start,
      end: block.end,
      busy: true,
    });
    return onDays(
      timedDays(block.start, block.end, timeZone),
      inWindow,
      entryKey(alias, id),
      value,
    );
  });
};

/** The brain day bead for a local date. */
export const dayIdOf = (day: string): string => `day-${day}`;
