// Google to brain, incrementally: put a batch of changed events from one source
// calendar onto the day beads, touching only those events' keys.
//
// Same entries and keys as the full import (src/import/entries.ts): an edited event
// is rewritten in place, a moved one leaves the days it no longer covers, and a
// cancelled one is removed. All window days are read in one call so a moved or
// cancelled event can be found wherever it was. A day with nothing to write is not
// written; a day with no bead gets one first (provision.ts).
//
// scope "changed" touches only the given events' keys (an incremental read).
// scope "all" also removes every other key of this source (a full read that
// replaces what the source had, after Google said the sync token expired).

import type { ProviderEvent } from "../adapters/provider.js";
import type { DayBeadFeed, DayStore } from "../import/day-store.js";
import {
  type DayEntry,
  dayIdOf,
  entryKey,
  eventEntries,
  type ImportWindow,
  KEY_PREFIX,
} from "../import/entries.js";

interface PullTarget {
  readonly feed: DayBeadFeed;
  readonly store: DayStore;
  /** Make sure these local days have beads before anything is written to them. */
  readonly ensureDays: (days: readonly string[]) => Promise<void>;
}

interface DayWrite {
  readonly dayId: string;
  readonly set: Record<string, string>;
  readonly unset: string[];
}

const byDay = (entries: readonly DayEntry[]): Map<string, Map<string, string>> => {
  const out = new Map<string, Map<string, string>>();
  for (const e of entries) {
    const day = out.get(e.day) ?? new Map<string, string>();
    day.set(e.key, e.value);
    out.set(e.day, day);
  }
  return out;
};

const planDay = (
  held: Readonly<Record<string, string>>,
  wanted: ReadonlyMap<string, string>,
  inScope: (key: string) => boolean,
): { set: Record<string, string>; unset: string[] } => {
  const set: Record<string, string> = {};
  for (const [key, value] of wanted) if (held[key] !== value) set[key] = value;
  const unset = Object.keys(held).filter((key) => inScope(key) && !wanted.has(key));
  return { set, unset };
};

/** The writes that bring the window's day beads in line with these events. Pure. */
const planPull = (
  alias: string,
  events: readonly ProviderEvent[],
  held: ReadonlyMap<string, Readonly<Record<string, string>>>,
  window: ImportWindow,
  timeZone: string,
  scope: "changed" | "all",
): DayWrite[] => {
  const changed = new Set(events.map((e) => entryKey(alias, e.id)));
  const prefix = `${KEY_PREFIX}${alias}.`;
  const inScope = (key: string) => (scope === "all" ? key.startsWith(prefix) : changed.has(key));
  const wanted = byDay(eventEntries(alias, events, window, timeZone));
  const writes: DayWrite[] = [];
  for (const day of window.days) {
    const dayId = dayIdOf(day);
    const plan = planDay(held.get(dayId) ?? {}, wanted.get(day) ?? new Map(), inScope);
    if (Object.keys(plan.set).length + plan.unset.length > 0) writes.push({ dayId, ...plan });
  }
  return writes;
};

/** Apply one source's events to brain; returns how many day beads were written. */
export const pullOntoDays = async (
  target: PullTarget,
  alias: string,
  events: readonly ProviderEvent[],
  window: ImportWindow,
  timeZone: string,
  scope: "changed" | "all",
): Promise<number> => {
  if (events.length === 0 && scope === "changed") return 0;
  const beads = await target.feed.many(window.days.map(dayIdOf));
  const held = new Map(beads.map((b) => [b.id, b.metadata]));
  const writes = planPull(alias, events, held, window, timeZone, scope);
  const missing = writes.filter((w) => !held.has(w.dayId)).map((w) => w.dayId.slice(4));
  if (missing.length > 0) await target.ensureDays(missing);
  for (const w of writes) await target.store.write(w.dayId, w.set, w.unset);
  return writes.length;
};
