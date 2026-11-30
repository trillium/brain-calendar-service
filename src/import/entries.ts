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
import { isBrainOrigin } from "./origin.js";

/** Every key this import writes starts with this; no other key is ever touched. */
export const KEY_PREFIX = "gcal.";
/** A bead metadata key must match ^[a-zA-Z_][a-zA-Z0-9_./]*$. */
const KEY_SAFE_ID = /^[A-Za-z0-9_]{1,200}$/;
/** A guard against a pathological range: no enumeration yields more days than this. */
const MAX_DAYS = 367;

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

/** Local dates from `first` to `last` inclusive, at most MAX_DAYS of them. */
const datesBetween = (first: string, last: string): string[] => {
  const out: string[] = [];
  for (let d = first; d <= last && out.length < MAX_DAYS; d = addDays(d, 1)) out.push(d);
  return out;
};

/** A span of local dates, first and last inclusive. */
type Span = readonly [first: string, last: string];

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
const timedSpan = (start: string, end: string | undefined, timeZone: string): Span => {
  const s = new Date(start);
  const e = new Date(end ?? start);
  const lastInstant = e.getTime() > s.getTime() ? new Date(e.getTime() - 1) : s;
  return [localDate(s, timeZone), localDate(lastInstant, timeZone)];
};

/** An all-day event's end date is exclusive. */
const allDaySpan = (start: string, end: string | undefined): Span => [
  start,
  end !== undefined && end > start ? addDays(end, -1) : start,
];

const eventSpan = (event: ProviderEvent, timeZone: string): Span | undefined => {
  if (event.start?.dateTime !== undefined) {
    return timedSpan(event.start.dateTime, event.end?.dateTime, timeZone);
  }
  if (event.start?.date !== undefined) return allDaySpan(event.start.date, event.end?.date);
  return undefined;
};

/** One entry per window day the span overlaps: the span is clipped to the window first. */
const onDays = (
  span: Span | undefined,
  window: ImportWindow,
  key: string,
  value: string,
): DayEntry[] => {
  const lo = window.days[0];
  const hi = window.days[window.days.length - 1];
  if (span === undefined || lo === undefined || hi === undefined) return [];
  const first = span[0] > lo ? span[0] : lo;
  const last = span[1] < hi ? span[1] : hi;
  return datesBetween(first, last).map((day) => ({ day, key, value }));
};

/**
 * The entries a set of events puts on day beads. A cancelled event puts none, and
 * neither does an event the service pushed from a brain entry (origin.ts): its brain
 * entry is already that event, so importing it would show it twice.
 */
export const eventEntries = (
  alias: string,
  events: readonly ProviderEvent[],
  window: ImportWindow,
  timeZone: string,
): DayEntry[] => {
  return events
    .filter((event) => event.status !== "cancelled" && !isBrainOrigin(event))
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
      return onDays(eventSpan(event, timeZone), window, entryKey(alias, event.id), value);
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
    return onDays(timedSpan(block.start, block.end, timeZone), window, entryKey(alias, id), value);
  });
};

/** The brain day bead for a local date. */
export const dayIdOf = (day: string): string => `day-${day}`;
