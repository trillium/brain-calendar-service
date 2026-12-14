// The calendar core: what the brain day beads hold, read for agents. Pure over beads.
//
// Two kinds of entry sit on a day bead (docs/live-sync.md):
//   gcal.<alias>.<event id>  imported from Google by the live sync: read only here
//   cal.<id>                 authored in brain: editable, and pushed to Google by the sync
// A bead the sync wrote and one an agent wrote are told apart by the key prefix alone.

import type { DayBead, DayBeadFeed } from "../import/day-store.js";
import { dayIdOf, KEY_PREFIX } from "../import/entries.js";
import { entryIdOf, parseEntry } from "../live/entry.js";
import { addDays } from "./tz.js";
import { daysOf, type Window } from "./window.js";

const ENTRY_PREFIX = "cal.";
const DAY_BEAD = /^day-(\d{4}-\d{2}-\d{2})$/;

interface ShownEntry {
  readonly day: string;
  readonly id: string;
  /** "brain" for an editable cal.* entry, the calendar alias for an imported one. */
  readonly source: string;
  readonly mode: "edit" | "read-only";
  readonly title: string;
  readonly start: string;
  readonly end: string;
  readonly allDay: boolean;
  readonly description: string;
  readonly location: string;
}

export interface CalendarProblem {
  readonly kind: "invalid" | "bad_key" | "duplicate";
  readonly day: string;
  readonly id: string;
  readonly detail: string;
}

const dayOf = (bead: DayBead): string | undefined => DAY_BEAD.exec(bead.id)?.[1];

const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** An imported entry, or undefined when its value is not what the import writes. */
const importedEntry = (day: string, key: string, value: string): ShownEntry | undefined => {
  let json: unknown;
  try {
    json = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (typeof json !== "object" || json === null) return undefined;
  const v = json as Record<string, unknown>;
  const rest = key.slice(KEY_PREFIX.length);
  const dot = rest.indexOf(".");
  const alias = text(v.calendar) || (dot < 0 ? rest : rest.slice(0, dot));
  return {
    day,
    id: text(v.id) || (dot < 0 ? rest : rest.slice(dot + 1)),
    source: alias,
    mode: "read-only",
    title: text(v.title),
    start: text(v.start),
    end: text(v.end),
    allDay: v.allDay === true,
    description: "",
    location: "",
  };
};

const brainEntry = (day: string, key: string, value: string): ShownEntry | undefined => {
  const id = entryIdOf(key);
  const parsed = parseEntry(value);
  if (id === undefined || !parsed.ok) return undefined;
  const f = parsed.fields;
  return { day, id, source: "brain", mode: "edit", ...f };
};

const order = (a: ShownEntry, b: ShownEntry): number =>
  a.day.localeCompare(b.day) ||
  Number(b.allDay) - Number(a.allDay) ||
  Date.parse(a.start) - Date.parse(b.start) ||
  a.id.localeCompare(b.id);

/**
 * The entries on these beads, in time order. An imported event spanning several days sits
 * on each day's bead under one key; it is listed once, on the first day it is seen.
 */
const entriesOf = (beads: readonly DayBead[]): ShownEntry[] => {
  const seenImported = new Set<string>();
  const out: ShownEntry[] = [];
  const sorted = [...beads].sort((a, b) => a.id.localeCompare(b.id));
  for (const bead of sorted) {
    const day = dayOf(bead);
    if (day === undefined) continue;
    for (const [key, value] of Object.entries(bead.metadata)) {
      if (key.startsWith(KEY_PREFIX)) {
        if (seenImported.has(key)) continue;
        seenImported.add(key);
        const entry = importedEntry(day, key, value);
        if (entry !== undefined) out.push(entry);
      } else if (key.startsWith(ENTRY_PREFIX)) {
        const entry = brainEntry(day, key, value);
        if (entry !== undefined) out.push(entry);
      }
    }
  }
  return out.sort(order);
};

/** Invalid cal.* entries, and entry ids held on more than one day. */
const problemsOf = (beads: readonly DayBead[]): CalendarProblem[] => {
  const problems: CalendarProblem[] = [];
  const daysById = new Map<string, string[]>();
  for (const bead of [...beads].sort((a, b) => a.id.localeCompare(b.id))) {
    const day = dayOf(bead);
    if (day === undefined) continue;
    for (const [key, value] of Object.entries(bead.metadata)) {
      if (!key.startsWith(ENTRY_PREFIX)) continue;
      const id = entryIdOf(key);
      if (id === undefined) {
        problems.push({
          kind: "bad_key",
          day,
          id: key.slice(ENTRY_PREFIX.length),
          detail: "id must be 1 to 64 letters, digits or _",
        });
        continue;
      }
      daysById.set(id, [...(daysById.get(id) ?? []), day]);
      const parsed = parseEntry(value);
      if (!parsed.ok) problems.push({ kind: "invalid", day, id, detail: parsed.error });
    }
  }
  for (const [id, days] of daysById) {
    if (days.length < 2) continue;
    for (const day of days) {
      const others = days.filter((d) => d !== day).join(", ");
      problems.push({ kind: "duplicate", day, id, detail: `also on ${others}` });
    }
  }
  return problems.sort((a, b) => a.day.localeCompare(b.day) || a.id.localeCompare(b.id));
};

/** What `show` answers: the entries of a window, from one read of its day beads. */
export const readWindow = async (feed: DayBeadFeed, window: Window): Promise<ShownEntry[]> =>
  entriesOf(await feed.many(daysOf(window).map(dayIdOf)));

/** The record `show` and calendar_read both return, so the two cannot drift. */
export const showReport = async (feed: DayBeadFeed, window: Window, zone: string) => ({
  tz: zone,
  from: window.from,
  to: window.to,
  entries: await readWindow(feed, window),
});

/** The fix for a kind, written with the first problem of that kind so it can be run as shown. */
const FIX: Readonly<Record<CalendarProblem["kind"], (p: CalendarProblem) => string>> = {
  invalid: (p) =>
    `invalid: rewrite it whole: calendar-axi change ${p.id} --day ${p.day} --title <t> --start <time> [--end <time>]`,
  bad_key: (p) =>
    `bad_key: this tool cannot address the key; the owner removes it: day update day-${p.day} --unset-metadata cal.${p.id}`,
  duplicate: (p) =>
    `duplicate: the owner keeps one copy and removes the other: day update day-${p.day} --unset-metadata cal.${p.id}`,
};

/** The record `problems` and calendar_problems both return. */
export const problemsReport = (found: readonly CalendarProblem[], window: Window | undefined) => {
  const hints = [...new Set(found.map((p) => p.kind))].map((kind) =>
    FIX[kind](found.find((p) => p.kind === kind) as CalendarProblem),
  );
  return {
    scope: window === undefined ? "every day bead" : `${window.from}..${window.to}`,
    count: found.length,
    problems: found,
    ...(hints.length > 0 ? { hints } : {}),
  };
};

/** What `problems` answers: one read of the window's beads, or of every day bead. */
export const readProblems = async (
  feed: DayBeadFeed,
  window: Window | undefined,
): Promise<CalendarProblem[]> =>
  problemsOf(
    window === undefined
      ? await feed.updatedAfter(undefined)
      : await feed.many(daysOf(window).map(dayIdOf)),
  );

/** What the home view answers: today's and tomorrow's entries. */
export const readHome = (feed: DayBeadFeed, today: string): Promise<ShownEntry[]> =>
  readWindow(feed, { from: today, to: addDays(today, 1) });
