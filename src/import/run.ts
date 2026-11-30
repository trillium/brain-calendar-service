// One Google-to-brain import: read every source calendar, then bring each day
// bead in the window to exactly what the calendars hold.
//
// Read-only on Google: the import is handed CalendarReaders, which cannot write.
// Idempotent on brain: each event is one metadata key on its day bead, keyed by
// source and Google event id, and a day is written only when what it holds
// differs from what the calendars hold. A rerun with nothing changed writes nothing.
//
// No silent loss. A source that could not be read keeps every entry it already
// had (its keys are not touched, because absence from a failed read is not
// absence from the calendar), and the run reports it and is not ok. A day with no
// bead is reported as missing, never created here.

import type { CalendarReader } from "../adapters/gog/reader.js";
import type { DayStore } from "./day-store.js";
import {
  busyEntries,
  type DayEntry,
  dayIdOf,
  eventEntries,
  type ImportWindow,
  importWindow,
  KEY_PREFIX,
} from "./entries.js";
import type { ImportConfig, ImportSource } from "./sources.js";

interface SourceReport {
  readonly alias: string;
  readonly mode: ImportSource["mode"];
  readonly state: "read" | "failed";
  readonly error?: string;
  /** Entries per local day, for the days in the window. */
  readonly perDay: Readonly<Record<string, number>>;
  readonly events: number;
}

type DayState = "written" | "would-write" | "unchanged" | "missing" | "failed";

interface DayReport {
  readonly day: string;
  readonly beadId: string;
  readonly state: DayState;
  readonly set: number;
  readonly unset: number;
  readonly wanted: number;
  readonly error?: string;
}

export interface ImportReport {
  readonly ok: boolean;
  readonly dryRun: boolean;
  readonly window: { readonly first: string; readonly last: string; readonly days: number };
  readonly sources: readonly SourceReport[];
  readonly days: readonly DayReport[];
}

interface ImportInput {
  readonly config: ImportConfig;
  readonly readerFor: (account: string) => CalendarReader;
  readonly dayStore: DayStore;
  readonly now: Date;
  readonly dryRun: boolean;
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const readSource = async (
  input: ImportInput,
  source: ImportSource,
  window: ImportWindow,
): Promise<DayEntry[]> => {
  const reader = input.readerFor(source.account);
  const range = { from: window.from, to: window.to };
  const tz = input.config.timeZone;
  if (source.mode === "freebusy") {
    return busyEntries(source.alias, await reader.freeBusy(source.calendarId, range), window, tz);
  }
  return eventEntries(source.alias, await reader.listEvents(source.calendarId, range), window, tz);
};

const sourceReport = (source: ImportSource, entries: readonly DayEntry[]): SourceReport => {
  const perDay: Record<string, number> = {};
  for (const entry of entries) perDay[entry.day] = (perDay[entry.day] ?? 0) + 1;
  return {
    alias: source.alias,
    mode: source.mode,
    state: "read",
    perDay,
    events: new Set(entries.map((e) => e.key)).size,
  };
};

const aliasOf = (key: string): string => key.slice(KEY_PREFIX.length).split(".")[0] ?? "";

/** What to change on one day, given what it holds and what the calendars hold. */
const diffDay = (
  held: Readonly<Record<string, string>>,
  wanted: ReadonlyMap<string, string>,
  mayRemove: (alias: string) => boolean,
) => {
  const set: Record<string, string> = {};
  for (const [key, value] of wanted) if (held[key] !== value) set[key] = value;
  const unset = Object.keys(held).filter(
    (key) => key.startsWith(KEY_PREFIX) && !wanted.has(key) && mayRemove(aliasOf(key)),
  );
  return { set, unset };
};

const syncDay = async (
  input: ImportInput,
  day: string,
  wanted: ReadonlyMap<string, string>,
  mayRemove: (alias: string) => boolean,
): Promise<DayReport> => {
  const beadId = dayIdOf(day);
  const base = { day, beadId, wanted: wanted.size };
  try {
    const held = await input.dayStore.read(beadId);
    if (held === null) return { ...base, state: "missing", set: 0, unset: 0 };
    const { set, unset } = diffDay(held, wanted, mayRemove);
    const counts = { set: Object.keys(set).length, unset: unset.length };
    if (counts.set + counts.unset === 0) return { ...base, state: "unchanged", ...counts };
    if (input.dryRun) return { ...base, state: "would-write", ...counts };
    await input.dayStore.write(beadId, set, unset);
    return { ...base, state: "written", ...counts };
  } catch (error) {
    return { ...base, state: "failed", set: 0, unset: 0, error: messageOf(error) };
  }
};

const isOk = (sources: readonly SourceReport[], days: readonly DayReport[]): boolean =>
  sources.every((s) => s.state === "read") &&
  days.every((d) => d.state !== "failed" && !(d.state === "missing" && d.wanted > 0));

export const runImport = async (input: ImportInput): Promise<ImportReport> => {
  const { config } = input;
  const window = importWindow(input.now, config.timeZone, config.daysAhead);
  const wanted = new Map<string, Map<string, string>>(window.days.map((d) => [d, new Map()]));
  const sources: SourceReport[] = [];
  const unread = new Set<string>();
  for (const source of config.sources) {
    try {
      const entries = await readSource(input, source, window);
      for (const e of entries) wanted.get(e.day)?.set(e.key, e.value);
      sources.push(sourceReport(source, entries));
    } catch (error) {
      unread.add(source.alias);
      const failed = { alias: source.alias, mode: source.mode, perDay: {}, events: 0 };
      sources.push({ ...failed, state: "failed", error: messageOf(error) });
    }
  }
  // An alias no longer configured is removed; one whose read failed is kept as is.
  const mayRemove = (alias: string) => !unread.has(alias);
  const days: DayReport[] = [];
  for (const day of window.days) {
    days.push(await syncDay(input, day, wanted.get(day) ?? new Map(), mayRemove));
  }
  return {
    ok: isOk(sources, days),
    dryRun: input.dryRun,
    window: {
      first: window.days[0] ?? "",
      last: window.days.at(-1) ?? "",
      days: window.days.length,
    },
    sources,
    days,
  };
};
