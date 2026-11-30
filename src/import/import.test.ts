// The Google-to-brain import, against an in-memory day store and a fake reader.
// No gog, no brain store and no network is reached.

import { describe, expect, it } from "vitest";
import type { BusyBlock, CalendarReader } from "../adapters/gog/reader.js";
import type { ProviderEvent } from "../adapters/provider.js";
import type { DayStore } from "./day-store.js";
import { busyEntries, entryKey, eventEntries, importWindow } from "./entries.js";
import { runImport } from "./run.js";
import { type ImportConfig, parseSources, SourcesError } from "./sources.js";

const TZ = "America/Los_Angeles";
// 2026-11-30 09:00 in Los Angeles.
const NOW = new Date("2026-11-30T17:00:00Z");

const timed = (id: string, start: string, end: string, extra: object = {}): ProviderEvent => ({
  id,
  summary: `event ${id}`,
  start: { dateTime: start },
  end: { dateTime: end },
  privateProperties: {},
  ...extra,
});

const config = (over: Partial<ImportConfig> = {}): ImportConfig => ({
  timeZone: TZ,
  daysAhead: 2,
  sources: [
    { alias: "work", account: "me@example.com", calendarId: "primary", mode: "events" },
    { alias: "hats", account: "me@example.com", calendarId: "hats@example.com", mode: "freebusy" },
  ],
  ...over,
});

const memoryDays = (days: string[]) => {
  const beads = new Map(days.map((d) => [`day-${d}`, { brain_slug: d } as Record<string, string>]));
  const writes: { dayId: string; set: Record<string, string>; unset: readonly string[] }[] = [];
  const store: DayStore = {
    read: async (dayId) => (beads.has(dayId) ? { ...beads.get(dayId) } : null),
    write: async (dayId, set, unset) => {
      writes.push({ dayId, set: { ...set }, unset });
      const bead = beads.get(dayId) ?? {};
      for (const k of unset) delete bead[k];
      beads.set(dayId, { ...bead, ...set });
    },
  };
  return { store, beads, writes };
};

const reader = (events: ProviderEvent[], busy: BusyBlock[] = []) => {
  const calls: string[] = [];
  const r: CalendarReader = {
    listEvents: async (id) => {
      calls.push(`events:${id}`);
      return events;
    },
    freeBusy: async (id) => {
      calls.push(`freebusy:${id}`);
      return busy;
    },
  };
  return { r, calls };
};

const run = (
  store: DayStore,
  r: CalendarReader,
  over: { dryRun?: boolean; cfg?: ImportConfig } = {},
) =>
  runImport({
    config: over.cfg ?? config(),
    readerFor: () => r,
    dayStore: store,
    now: NOW,
    dryRun: over.dryRun ?? false,
  });

describe("the window", () => {
  it("is today through today + daysAhead, in the import's zone", () => {
    const w = importWindow(NOW, TZ, 30);
    expect(w.days[0]).toBe("2026-11-30");
    expect(w.days.at(-1)).toBe("2026-12-30");
    expect(w.days).toHaveLength(31);
    expect(w.from <= "2026-11-30T08:00:00Z" && w.to >= "2026-12-31T08:00:00Z").toBe(true);
  });

  it("is not cut short for a long daysAhead", () => {
    const w = importWindow(NOW, TZ, 366);
    expect(w.days).toHaveLength(367);
    expect(w.days.at(-1)).toBe("2027-12-01");
  });

  it("takes today from the zone, not from UTC", () => {
    // 2026-12-01 02:00 UTC is still 2026-11-30 in Los Angeles.
    expect(importWindow(new Date("2026-12-01T02:00:00Z"), TZ, 0).days).toEqual(["2026-11-30"]);
  });
});

describe("entries", () => {
  const w = importWindow(NOW, TZ, 2);

  it("put a timed event on its local day, keyed by source and event id", () => {
    const [entry, ...rest] = eventEntries(
      "work",
      [timed("abc", "2026-12-01T18:00:00-08:00", "2026-12-01T19:00:00-08:00")],
      w,
      TZ,
    );
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({ day: "2026-12-01", key: "gcal.work.abc" });
    expect(JSON.parse(entry?.value ?? "")).toEqual({
      id: "abc",
      calendar: "work",
      title: "event abc",
      start: "2026-12-01T18:00:00-08:00",
      end: "2026-12-01T19:00:00-08:00",
    });
  });

  it("put an event crossing midnight on both days, and an all-day event on its dates", () => {
    const events = [
      timed("late", "2026-11-30T23:00:00-08:00", "2026-12-01T01:00:00-08:00"),
      {
        id: "trip",
        start: { date: "2026-12-01" },
        end: { date: "2026-12-03" },
        privateProperties: {},
      },
    ];
    const days = eventEntries("work", events, w, TZ).map((e) => `${e.key}@${e.day}`);
    expect(days).toEqual([
      "gcal.work.late@2026-11-30",
      "gcal.work.late@2026-12-01",
      "gcal.work.trip@2026-12-01",
      "gcal.work.trip@2026-12-02",
    ]);
  });

  it("put a long event that began before the window on every window day it overlaps", () => {
    const month = importWindow(NOW, TZ, 30);
    const quarter = {
      id: "q4",
      start: { date: "2026-10-01" },
      end: { date: "2027-01-01" },
      privateProperties: {},
    };
    const days = eventEntries("work", [quarter], month, TZ).map((e) => e.day);
    expect(days).toEqual(month.days);
    expect(days).toHaveLength(31);
    const busy = busyEntries(
      "hats",
      [{ start: "2026-09-01T00:00:00Z", end: "2027-02-01T00:00:00Z" }],
      month,
      TZ,
    ).map((e) => e.day);
    expect(busy).toEqual(month.days);
  });

  it("skip cancelled events and anything outside the window", () => {
    const events = [
      timed("gone", "2026-12-01T10:00:00Z", "2026-12-01T11:00:00Z", { status: "cancelled" }),
      timed("later", "2027-02-01T10:00:00Z", "2027-02-01T11:00:00Z"),
    ];
    expect(eventEntries("work", events, w, TZ)).toEqual([]);
  });

  it("turn a busy block into an untitled busy entry with a stable id", () => {
    const [entry] = busyEntries(
      "hats",
      [{ start: "2026-12-01T20:30:00Z", end: "2026-12-01T21:30:00Z" }],
      w,
      TZ,
    );
    expect(entry?.key).toBe("gcal.hats.busy_20261201T203000Z_20261201T213000Z");
    expect(JSON.parse(entry?.value ?? "")).toMatchObject({ title: "busy", busy: true });
  });

  it("hash an event id a metadata key cannot carry", () => {
    expect(entryKey("work", "abc_20261201T140000Z")).toBe("gcal.work.abc_20261201T140000Z");
    expect(entryKey("work", "x@y")).toMatch(/^gcal\.work\.h[0-9a-f]{16}$/);
  });
});

describe("a run", () => {
  const events = [timed("abc", "2026-12-01T10:00:00-08:00", "2026-12-01T11:00:00-08:00")];
  const busy = [{ start: "2026-11-30T21:00:00Z", end: "2026-11-30T22:00:00Z" }];

  it("writes each event onto its day bead and leaves other keys alone", async () => {
    const days = memoryDays(["2026-11-30", "2026-12-01", "2026-12-02"]);
    const report = await run(days.store, reader(events, busy).r);
    expect(report.ok).toBe(true);
    expect(days.beads.get("day-2026-12-01")).toMatchObject({
      brain_slug: "2026-12-01",
      "gcal.work.abc": expect.stringContaining('"id":"abc"'),
    });
    expect(Object.keys(days.beads.get("day-2026-11-30") ?? {})).toEqual([
      "brain_slug",
      "gcal.hats.busy_20261130T210000Z_20261130T220000Z",
    ]);
    expect(report.sources.map((s) => [s.alias, s.events])).toEqual([
      ["work", 1],
      ["hats", 1],
    ]);
  });

  it("is idempotent: a rerun with nothing changed writes nothing", async () => {
    const days = memoryDays(["2026-11-30", "2026-12-01", "2026-12-02"]);
    await run(days.store, reader(events, busy).r);
    const writes = days.writes.length;
    const again = await run(days.store, reader(events, busy).r);
    expect(days.writes).toHaveLength(writes);
    expect(again.days.every((d) => d.state === "unchanged")).toBe(true);
  });

  it("updates an edited event in place and moves a rescheduled one", async () => {
    const days = memoryDays(["2026-11-30", "2026-12-01", "2026-12-02"]);
    await run(days.store, reader(events).r);
    const moved = [timed("abc", "2026-12-02T10:00:00-08:00", "2026-12-02T12:00:00-08:00")];
    await run(days.store, reader(moved).r);
    expect(days.beads.get("day-2026-12-01")).not.toHaveProperty("gcal.work.abc");
    expect(days.beads.get("day-2026-12-02")?.["gcal.work.abc"]).toContain("12:00:00-08:00");
  });

  it("keeps a source's entries when that source could not be read", async () => {
    const days = memoryDays(["2026-11-30", "2026-12-01", "2026-12-02"]);
    await run(days.store, reader(events).r);
    const failing: CalendarReader = {
      listEvents: async () => {
        throw new Error("no stored token");
      },
      freeBusy: async () => [],
    };
    const report = await run(days.store, failing);
    expect(report.ok).toBe(false);
    expect(report.sources[0]).toMatchObject({ state: "failed", error: "no stored token" });
    expect(days.beads.get("day-2026-12-01")).toHaveProperty(["gcal.work.abc"]);
  });

  it("reports a day with no bead as missing and never creates it", async () => {
    const days = memoryDays(["2026-11-30", "2026-12-02"]);
    const report = await run(days.store, reader(events).r);
    expect(report.ok).toBe(false);
    expect(report.days.find((d) => d.day === "2026-12-01")).toMatchObject({
      state: "missing",
      wanted: 1,
    });
    expect(days.beads.has("day-2026-12-01")).toBe(false);
  });

  it("writes nothing in a dry-run", async () => {
    const days = memoryDays(["2026-11-30", "2026-12-01", "2026-12-02"]);
    const report = await run(days.store, reader(events, busy).r, { dryRun: true });
    expect(days.writes).toEqual([]);
    expect(report.days.filter((d) => d.state === "would-write")).toHaveLength(2);
  });

  it("removes entries of a source that is no longer configured", async () => {
    const days = memoryDays(["2026-11-30", "2026-12-01", "2026-12-02"]);
    await run(days.store, reader(events, busy).r);
    const onlyWork = config({ sources: [config().sources[0] as ImportConfig["sources"][0]] });
    await run(days.store, reader(events).r, { cfg: onlyWork });
    expect(Object.keys(days.beads.get("day-2026-11-30") ?? {})).toEqual(["brain_slug"]);
  });

  it("reads each source once, through listEvents or freeBusy only", async () => {
    const days = memoryDays(["2026-11-30", "2026-12-01", "2026-12-02"]);
    const { r, calls } = reader(events, busy);
    await run(days.store, r);
    expect(calls).toEqual(["events:primary", "freebusy:hats@example.com"]);
  });
});

describe("the sources file", () => {
  const raw = {
    timeZone: TZ,
    daysAhead: 30,
    sources: [{ alias: "work", account: "me@example.com", calendarId: "primary", mode: "events" }],
  };

  it("accepts a valid list", () => {
    expect(parseSources(raw).sources).toHaveLength(1);
  });

  it("refuses a holiday calendar, a duplicate alias, a bad alias and an unknown zone", () => {
    const source = raw.sources[0];
    const holiday = { ...source, calendarId: "en.usa#holiday@group.v.calendar.google.com" };
    for (const bad of [
      { ...raw, sources: [holiday] },
      { ...raw, sources: [source, source] },
      { ...raw, sources: [{ ...source, alias: "Has-Dash" }] },
      { ...raw, timeZone: "Mars/Olympus" },
      { ...raw, sources: [{ ...source, mode: "write" }] },
    ]) {
      expect(() => parseSources(bad)).toThrow(SourcesError);
    }
  });
});
