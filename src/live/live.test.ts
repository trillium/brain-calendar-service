// The live two-way sync, end to end against an in-memory Google and brain.

import { beforeEach, describe, expect, it } from "vitest";
import type { CalendarReader } from "../adapters/gog/reader.js";
import type { ImportConfig } from "../import/sources.js";
import { allow } from "../sync/loop/policy.js";
import { type Counters, countingProvider, countingStore, zeroCounters } from "./counting.js";
import { createLiveEngine, type LiveEngine } from "./engine.js";
import {
  type Clock,
  type FakeBrain,
  type FakeGoogle,
  fakeBrain,
  fakeGoogle,
  fakePeriods,
  makeClock,
} from "./fakes.test-helpers.js";

const TZ = "America/Los_Angeles";
const BRAIN_CAL = "brain-cal";
const WORK_CAL = "work-cal";
// 2026-11-30 09:00 in Los Angeles.
const START = Date.parse("2026-11-30T17:00:00Z");

const config: ImportConfig = {
  timeZone: TZ,
  daysAhead: 3,
  sources: [
    { alias: "work", account: "me@example.com", calendarId: WORK_CAL, mode: "events" },
    {
      alias: "brain",
      account: "me@example.com",
      calendarId: BRAIN_CAL,
      mode: "events",
      push: true,
    },
  ],
};

const noFreeBusy: CalendarReader = {
  listEvents: async () => [],
  freeBusy: async () => [],
};

const entry = (title: string, start: string, end: string) => JSON.stringify({ title, start, end });

let clock: Clock;
let google: FakeGoogle;
let brain: FakeBrain;
let counters: Counters;
let engine: LiveEngine;
let periods: ReturnType<typeof fakePeriods>;
let tokens: Map<string, string>;

const build = (writable = true, cfg = config) => {
  counters = zeroCounters();
  tokens = new Map();
  periods = fakePeriods(brain, ["year-2026", "quarter-2026-q4", "month-2026-11", "month-2026-12"]);
  const policy = allow(
    "google",
    writable
      ? [
          [BRAIN_CAL, "INSERT"],
          [BRAIN_CAL, "UPDATE"],
        ]
      : [],
  );
  engine = createLiveEngine({
    config: cfg,
    syncReaderFor: () => google.reader(),
    readerFor: () => noFreeBusy,
    feed: brain.store,
    store: countingStore(brain.store, counters),
    periods: periods.store,
    push: { provider: countingProvider(google.provider(), counters), policy },
    now: clock.now,
    tokens,
  });
};

/** One pass of the loop, as the service runs it. */
const pass = async () => {
  clock.tick(5);
  await engine.pollBrain();
  for (const s of config.sources) await engine.pullSource(s.alias);
  return engine.settleDirty();
};

const writes = () => ({ ...counters, google: google.writes.length });

beforeEach(() => {
  clock = makeClock(START);
  google = fakeGoogle(clock);
  brain = fakeBrain(clock);
  brain.addDays("2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03");
});

describe("Google to brain", () => {
  it("imports every source onto its day bead, and an edit, a move and a cancel incrementally", async () => {
    build();
    google.put(WORK_CAL, {
      id: "w1",
      summary: "standup",
      start: { dateTime: "2026-12-01T10:00:00-08:00" },
      end: { dateTime: "2026-12-01T10:30:00-08:00" },
    });
    google.put(BRAIN_CAL, {
      id: "b1",
      summary: "made in Google",
      start: { dateTime: "2026-12-02T10:00:00-08:00" },
      end: { dateTime: "2026-12-02T11:00:00-08:00" },
    });
    await engine.reconcile();
    expect(JSON.parse(brain.meta("day-2026-12-01")["gcal.work.w1"] ?? "{}").title).toBe("standup");
    expect(JSON.parse(brain.meta("day-2026-12-02")["gcal.brain.b1"] ?? "{}").title).toBe(
      "made in Google",
    );

    google.edit(WORK_CAL, "w1", {
      summary: "standup (moved)",
      start: { dateTime: "2026-12-03T10:00:00-08:00" },
      end: { dateTime: "2026-12-03T10:30:00-08:00" },
    });
    expect(await engine.pullSource("work")).toBe(2);
    expect(brain.meta("day-2026-12-01")["gcal.work.w1"]).toBeUndefined();
    expect(JSON.parse(brain.meta("day-2026-12-03")["gcal.work.w1"] ?? "{}").title).toBe(
      "standup (moved)",
    );

    google.cancel(WORK_CAL, "w1");
    expect(await engine.pullSource("work")).toBe(1);
    expect(brain.meta("day-2026-12-03")["gcal.work.w1"]).toBeUndefined();
    expect(await engine.pullSource("work")).toBe(0);
    expect(google.writes).toEqual([]);
  });

  it("re-reads a calendar in full when Google says the sync token expired", async () => {
    build();
    google.put(WORK_CAL, {
      id: "w1",
      summary: "a",
      start: { dateTime: "2026-12-01T10:00:00-08:00" },
      end: { dateTime: "2026-12-01T11:00:00-08:00" },
    });
    await engine.reconcile();
    brain.set("day-2026-12-02", "gcal.work.stale", "{}");
    google.expired.add(WORK_CAL);
    expect(await engine.pullSource("work")).toBe(1);
    expect(brain.meta("day-2026-12-02")["gcal.work.stale"]).toBeUndefined();
    expect(brain.meta("day-2026-12-01")["gcal.work.w1"]).toBeDefined();
  });

  it("creates the day, month, quarter and year beads a window needs (2027)", async () => {
    clock = makeClock(Date.parse("2026-12-30T17:00:00Z"));
    google = fakeGoogle(clock);
    brain = fakeBrain(clock);
    brain.addDays("2026-12-30", "2026-12-31");
    build();
    google.put(WORK_CAL, {
      id: "ny",
      summary: "new year",
      start: { date: "2027-01-01" },
      end: { date: "2027-01-02" },
    });
    const report = await engine.reconcile();
    expect(periods.created).toEqual([
      "year-2027",
      "quarter-2027-q1",
      "month-2027-01",
      "day-2027-01-01",
      "day-2027-01-02",
    ]);
    expect(report.ok).toBe(true);
    expect(brain.meta("day-2027-01-01")["gcal.work.ny"]).toBeDefined();
  });
});

describe("brain to Google", () => {
  it("pushes a brain entry to the push calendar once, tagged, and does not echo it back", async () => {
    build();
    brain.set(
      "day-2026-12-01",
      "cal.dentist",
      entry("Dentist", "2026-12-01T15:00:00-08:00", "2026-12-01T16:00:00-08:00"),
    );
    await engine.reconcile();
    const { settled } = await engine.settleDirty();
    expect(settled.map((s) => s.action)).toEqual(["create"]);
    const [event] = google.live(BRAIN_CAL);
    expect(event?.summary).toBe("Dentist");
    expect(event?.privateProperties).toMatchObject({
      "bcs-origin": "brain",
      "bcs-entry": "dentist",
    });
    const settledWrites = writes();
    for (let i = 0; i < 4; i += 1) await pass();
    expect(writes()).toEqual(settledWrites);
    expect(Object.keys(brain.meta("day-2026-12-01"))).toEqual(["cal.dentist"]);
  });

  it("pushes a brain edit as an update and settles flat", async () => {
    build();
    brain.set(
      "day-2026-12-01",
      "cal.x",
      entry("X", "2026-12-01T15:00:00-08:00", "2026-12-01T16:00:00-08:00"),
    );
    await engine.reconcile();
    await engine.settleDirty();
    clock.tick(10);
    brain.set(
      "day-2026-12-01",
      "cal.x",
      entry("X later", "2026-12-01T17:00:00-08:00", "2026-12-01T18:00:00-08:00"),
    );
    const { settled } = await pass();
    expect(settled.map((s) => s.action)).toEqual(["push"]);
    expect(google.live(BRAIN_CAL)[0]?.summary).toBe("X later");
    const after = writes();
    for (let i = 0; i < 4; i += 1) await pass();
    expect(writes()).toEqual(after);
  });

  it("brings a Google edit of a pushed entry back into brain, moving it to its new day", async () => {
    build();
    brain.set(
      "day-2026-12-01",
      "cal.x",
      entry("X", "2026-12-01T15:00:00-08:00", "2026-12-01T16:00:00-08:00"),
    );
    await engine.reconcile();
    await engine.settleDirty();
    const id = google.live(BRAIN_CAL)[0]?.id as string;
    clock.tick(30);
    google.edit(BRAIN_CAL, id, {
      summary: "X in Google",
      start: { dateTime: "2026-12-02T09:00:00-08:00" },
      end: { dateTime: "2026-12-02T10:00:00-08:00" },
    });
    const { settled } = await pass();
    expect(settled.map((s) => s.action)).toEqual(["pull"]);
    expect(brain.meta("day-2026-12-01")["cal.x"]).toBeUndefined();
    expect(JSON.parse(brain.meta("day-2026-12-02")["cal.x"] ?? "{}")).toMatchObject({
      title: "X in Google",
      start: "2026-12-02T09:00:00-08:00",
    });
    expect(brain.meta("day-2026-12-02")[`gcal.brain.${id}`]).toBeUndefined();
    const after = writes();
    for (let i = 0; i < 4; i += 1) await pass();
    expect(writes()).toEqual(after);
  });

  it("removes the brain entry when its event is deleted in Google, and never deletes in Google", async () => {
    build();
    brain.set(
      "day-2026-12-01",
      "cal.x",
      entry("X", "2026-12-01T15:00:00-08:00", "2026-12-01T16:00:00-08:00"),
    );
    await engine.reconcile();
    await engine.settleDirty();
    google.cancel(BRAIN_CAL, google.live(BRAIN_CAL)[0]?.id as string);
    const { settled } = await pass();
    expect(settled.map((s) => s.action)).toEqual(["remove"]);
    expect(brain.meta("day-2026-12-01")["cal.x"]).toBeUndefined();
    expect((await pass()).settled).toEqual([]);
  });

  it("creates a new event when a removed entry is added back with the same content", async () => {
    build();
    const x = entry("X", "2026-12-01T15:00:00-08:00", "2026-12-01T16:00:00-08:00");
    brain.set("day-2026-12-01", "cal.x", x);
    await engine.reconcile();
    await engine.settleDirty();
    google.cancel(BRAIN_CAL, google.live(BRAIN_CAL)[0]?.id as string);
    expect((await pass()).settled.map((s) => s.action)).toEqual(["remove"]);
    clock.tick(60);
    await engine.reconcile();
    await engine.settleDirty();
    clock.tick(60);
    brain.set("day-2026-12-01", "cal.x", x);
    expect((await pass()).settled.map((s) => s.action)).toEqual(["create"]);
    expect(brain.meta("day-2026-12-01")["cal.x"]).toBe(x);
    expect(google.live(BRAIN_CAL)).toHaveLength(1);
    expect((await pass()).settled).toEqual([]);
  });

  it("removes an unchanged entry after a restart even if its bead was touched later", async () => {
    build();
    brain.set(
      "day-2026-12-01",
      "cal.x",
      entry("X", "2026-12-01T15:00:00-08:00", "2026-12-01T16:00:00-08:00"),
    );
    await engine.reconcile();
    await engine.settleDirty();
    google.cancel(BRAIN_CAL, google.live(BRAIN_CAL)[0]?.id as string);
    clock.tick(60);
    brain.set("day-2026-12-01", "note", "unrelated");
    build();
    await engine.reconcile();
    const { settled } = await engine.settleDirty();
    expect(settled.map((s) => s.action)).toEqual(["remove"]);
    expect(brain.meta("day-2026-12-01")["cal.x"]).toBeUndefined();
    expect(google.live(BRAIN_CAL)).toHaveLength(0);
  });

  it("leaves the Google event when the brain entry is deleted (deletes are off)", async () => {
    build();
    brain.set(
      "day-2026-12-01",
      "cal.x",
      entry("X", "2026-12-01T15:00:00-08:00", "2026-12-01T16:00:00-08:00"),
    );
    await engine.reconcile();
    await engine.settleDirty();
    brain.set("day-2026-12-01", "cal.x", undefined);
    const { settled } = await pass();
    expect(settled.map((s) => s.action)).toEqual(["orphan"]);
    expect(google.live(BRAIN_CAL)).toHaveLength(1);
  });

  it("lets the later writer win when both sides changed", async () => {
    build();
    brain.set(
      "day-2026-12-01",
      "cal.x",
      entry("X", "2026-12-01T15:00:00-08:00", "2026-12-01T16:00:00-08:00"),
    );
    await engine.reconcile();
    await engine.settleDirty();
    const id = google.live(BRAIN_CAL)[0]?.id as string;
    clock.tick(10);
    google.edit(BRAIN_CAL, id, { summary: "Google first" });
    clock.tick(10);
    brain.set(
      "day-2026-12-01",
      "cal.x",
      entry("brain later", "2026-12-01T15:00:00-08:00", "2026-12-01T16:00:00-08:00"),
    );
    await pass();
    expect(google.get(BRAIN_CAL, id)?.summary).toBe("brain later");
  });

  it("writes nothing to a calendar that is not on the allowlist", async () => {
    build(false);
    brain.set(
      "day-2026-12-01",
      "cal.x",
      entry("X", "2026-12-01T15:00:00-08:00", "2026-12-01T16:00:00-08:00"),
    );
    await engine.reconcile();
    const { failed } = await engine.settleDirty();
    expect([...failed.values()].map((e) => (e as Error).name)).toEqual(["PolicyViolation"]);
    expect(google.writes).toEqual([]);
  });

  it("reports an entry it cannot read instead of pushing it", async () => {
    build();
    brain.set("day-2026-12-01", "cal.bad", '{"title":"no times"}');
    await engine.reconcile();
    const { settled } = await engine.settleDirty();
    expect(settled.map((s) => s.action)).toEqual(["invalid"]);
    expect(google.writes).toEqual([]);
  });
});

describe("reconcile", () => {
  const X = () => entry("X", "2026-12-01T15:00:00-08:00", "2026-12-01T16:00:00-08:00");
  const title = (dayId: string, key: string) =>
    JSON.parse(brain.meta(dayId)[key] ?? "{}").title as string | undefined;

  it("pushes entries at any date once, and never again as their days leave the window", async () => {
    build();
    brain.set("day-2026-12-01", "cal.x", X());
    brain.addDays("2027-01-15");
    brain.set(
      "day-2027-01-15",
      "cal.far",
      entry("Far", "2027-01-15T15:00:00-08:00", "2027-01-15T16:00:00-08:00"),
    );
    await engine.reconcile();
    await engine.settleDirty();
    const inserts = [`insert ${BRAIN_CAL}`, `insert ${BRAIN_CAL}`];
    expect(google.writes).toEqual(inserts);
    clock.tick(4 * 24 * 60 * 60);
    for (let i = 0; i < 3; i += 1) {
      await engine.reconcile();
      const { settled } = await engine.settleDirty();
      expect(settled.filter((s) => s.action === "create")).toEqual([]);
    }
    expect(google.writes).toEqual(inserts);
  });

  it("keeps the old token when the brain-origin read fails, so a lost create is still found", async () => {
    build();
    await engine.reconcile();
    const before = tokens.get("brain");
    google.put(BRAIN_CAL, {
      id: "lost",
      summary: "X",
      start: { dateTime: "2026-12-01T15:00:00-08:00" },
      end: { dateTime: "2026-12-01T16:00:00-08:00" },
      privateProperties: { "bcs-origin": "brain", "bcs-entry": "x" },
    });
    brain.set("day-2026-12-01", "cal.x", X());
    const reader = google.reader();
    const brainOrigin = reader.brainOrigin;
    reader.brainOrigin = async () => {
      throw new Error("network");
    };
    await expect(engine.reconcile()).rejects.toThrow("network");
    reader.brainOrigin = brainOrigin;
    expect(tokens.get("brain")).toBe(before);
    await pass();
    expect(google.writes.filter((w) => w.startsWith("insert"))).toEqual([]);
  });

  const moveOut = (id: string) =>
    google.edit(BRAIN_CAL, id, {
      start: { dateTime: "2026-12-20T15:00:00-08:00" },
      end: { dateTime: "2026-12-20T16:00:00-08:00" },
    });

  it("creates no second event after a restart when the event was moved out of the window", async () => {
    build();
    brain.set("day-2026-12-01", "cal.x", X());
    await engine.reconcile();
    await engine.settleDirty();
    moveOut(google.live(BRAIN_CAL)[0]?.id as string);
    clock.tick(10);
    build();
    await engine.reconcile();
    await engine.settleDirty();
    expect(google.writes.filter((w) => w.startsWith("insert"))).toHaveLength(1);
    expect(title("day-2026-12-20", "cal.x")).toBe("X");
    expect(brain.meta("day-2026-12-01")["cal.x"]).toBeUndefined();
  });

  it("creates no second event after a 410 full read when the event was moved out of the window", async () => {
    build();
    brain.set("day-2026-12-01", "cal.x", X());
    await engine.reconcile();
    await engine.settleDirty();
    moveOut(google.live(BRAIN_CAL)[0]?.id as string);
    google.expired.add(BRAIN_CAL);
    await engine.pullSource("brain");
    google.expired.delete(BRAIN_CAL);
    await engine.settleDirty();
    expect(google.writes.filter((w) => w.startsWith("insert"))).toHaveLength(1);
    expect(title("day-2026-12-20", "cal.x")).toBe("X");
  });

  it("keeps when brain first saw an entry's value, so a later Google edit still wins", async () => {
    build();
    brain.set("day-2026-12-01", "cal.x", X());
    await engine.reconcile();
    await engine.settleDirty();
    const id = google.live(BRAIN_CAL)[0]?.id as string;
    clock.tick(10);
    brain.set(
      "day-2026-12-01",
      "cal.x",
      entry("brain first", "2026-12-01T15:00:00-08:00", "2026-12-01T16:00:00-08:00"),
    );
    await engine.pollBrain();
    clock.tick(10);
    google.edit(BRAIN_CAL, id, { summary: "Google later" });
    clock.tick(10);
    brain.set("day-2026-12-01", "note", "unrelated");
    await engine.reconcile();
    await engine.settleDirty();
    expect(title("day-2026-12-01", "cal.x")).toBe("Google later");
  });

  it("does not let the restart import's own writes make brain look newer", async () => {
    build();
    brain.set("day-2026-12-01", "cal.x", X());
    await engine.reconcile();
    await engine.settleDirty();
    const id = google.live(BRAIN_CAL)[0]?.id as string;
    clock.tick(10);
    brain.set(
      "day-2026-12-01",
      "cal.x",
      entry("brain first", "2026-12-01T15:00:00-08:00", "2026-12-01T16:00:00-08:00"),
    );
    clock.tick(10);
    google.edit(BRAIN_CAL, id, { summary: "Google later" });
    google.put(WORK_CAL, {
      id: "w1",
      summary: "standup",
      start: { dateTime: "2026-12-01T10:00:00-08:00" },
      end: { dateTime: "2026-12-01T10:30:00-08:00" },
    });
    clock.tick(10);
    build();
    await engine.reconcile();
    await engine.settleDirty();
    expect(title("day-2026-12-01", "gcal.work.w1")).toBe("standup");
    expect(title("day-2026-12-01", "cal.x")).toBe("Google later");
  });
});
