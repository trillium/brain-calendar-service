// add and change: brief for cli-core (add mints ids, validates, sets cal.<id> on the start
// day and creates a missing bead; change keeps the length when only the start moves and,
// on a day change, sets the new key before removing the old one; only cal.* keys, actor
// calendar-axi; idempotent writes).

import { describe, expect, it } from "vitest";
import { brainEntry, dayBead, imported, makeStore } from "./fakes.test-helpers.js";

const LA = ["--tz", "America/Los_Angeles", "--json"];

describe("add", () => {
  it("sets cal.<minted id> on the start day, in the zone, attributed to calendar-axi", async () => {
    const { run, beads, writes } = makeStore([dayBead("2026-12-05", { brain_slug: "keep" })]);
    const { data, exitCode } = await run(
      "add",
      "--title",
      "Dentist",
      "--start",
      "2026-12-05T15:00",
      "--minutes",
      "45",
      ...LA,
    );
    expect(exitCode).toBe(0);
    expect(data.result).toBe("created");
    expect(data.id).toMatch(/^c[0-9a-f]{16}$/);
    const bead = beads()["day-2026-12-05"];
    expect(bead?.metadata.brain_slug).toBe("keep");
    expect(JSON.parse(bead?.metadata[`cal.${data.id}`] ?? "")).toEqual({
      title: "Dentist",
      start: "2026-12-05T15:00:00-08:00",
      end: "2026-12-05T15:45:00-08:00",
    });
    expect(bead?.actor).toBe("calendar-axi");
    expect(writes()).toHaveLength(1);
  });

  it("uses the zone's local day, not UTC's, and the summer offset", async () => {
    const { run, beads } = makeStore([dayBead("2026-07-05")]);
    const { data } = await run("add", "--title", "Late", "--start", "2026-07-05T23:30", ...LA);
    expect(JSON.parse(beads()["day-2026-07-05"]?.metadata[`cal.${data.id}`] ?? "").start).toBe(
      "2026-07-05T23:30:00-07:00",
    );
  });

  it("makes the year, quarter, month and day beads a new day needs, parents first", async () => {
    const { run, beads, writes } = makeStore();
    const { data } = await run(
      "add",
      "--title",
      "New year",
      "--all-day",
      "--start",
      "2027-01-01",
      ...LA,
    );
    expect(data.entry).toMatchObject({ allDay: true, start: "2027-01-01", end: "2027-01-02" });
    expect(Object.keys(beads())).toEqual([
      "year-2027",
      "quarter-2027-q1",
      "month-2027-01",
      "day-2027-01-01",
    ]);
    expect(writes().map((c) => [c.kind, c.args[0]])).toEqual([
      ["year", "create"],
      ["quarter", "create"],
      ["month", "create"],
      ["day", "create"],
      ["day", "update"],
    ]);
    expect(Object.values(beads()).every((b) => b.actor === "calendar-axi")).toBe(true);
  });

  it("is idempotent with --id, and refuses the same id with other content", async () => {
    const { run, writes } = makeStore([dayBead("2026-12-05")]);
    const add = (title: string) =>
      run("add", "--id", "dentist", "--title", title, "--start", "2026-12-05T15:00", ...LA);
    expect((await add("Dentist")).data.result).toBe("created");
    const again = await add("Dentist");
    expect(again.data.result).toBe("unchanged");
    const clash = await add("Orthodontist");
    expect(clash.exitCode).toBe(2);
    expect(clash.data.error.code).toBe("ID_EXISTS");
    expect(clash.data.hints[0]).toContain("change dentist --day 2026-12-05");
    expect(writes()).toHaveLength(1);
  });

  it("answers a repeated plain add with the existing id and writes nothing", async () => {
    const { run, writes } = makeStore([dayBead("2026-12-05")]);
    const add = (start: string) => run("add", "--title", "Dentist", "--start", start, ...LA);
    const first = await add("2026-12-05T15:00");
    expect(first.data.result).toBe("created");
    const again = await add("2026-12-05T15:00");
    expect(again.data.result).toBe("unchanged");
    expect(again.data.id).toBe(first.data.id);
    expect(writes()).toHaveLength(1);
    const later = await add("2026-12-05T16:00");
    expect(later.data.result).toBe("created");
    expect(later.data.id).not.toBe(first.data.id);
    const twin = await run(
      "add",
      "--id",
      "twin",
      "--title",
      "Dentist",
      "--start",
      "2026-12-05T15:00",
      ...LA,
    );
    expect(twin.data.result).toBe("created");
  });

  it("writes nothing for invalid input and exits 2 with a fix hint", async () => {
    const { run, writes } = makeStore([dayBead("2026-12-05")]);
    const cases = [
      ["--title", "x", "--start", "2026-12-05T15:00", "--end", "2026-12-05T14:00"],
      ["--title", "x", "--start", "tomorrow at 3"],
      ["--title", "", "--start", "2026-12-05T15:00"],
      ["--title", "x", "--start", "2026-12-05T15:00", "--bogus"],
      ["--title", "x"],
      ["--title", "x", "--start", "2026-12-05T15:00", "--id", "bad-id"],
    ];
    for (const flags of cases) {
      const r = await run("add", ...flags, ...LA);
      expect(r.exitCode, flags.join(" ")).toBe(2);
      expect(r.data.error.code).toBe("VALIDATION_ERROR");
      expect(r.data.hints.length).toBeGreaterThan(0);
    }
    expect(writes()).toHaveLength(0);
  });
});

describe("change", () => {
  const original = brainEntry("Dentist", "2026-12-05T15:00:00-08:00", "2026-12-05T16:30:00-08:00", {
    description: "bring forms",
    colorId: "5",
  });
  const seed = () =>
    makeStore([
      dayBead("2026-12-05", {
        "cal.dentist": original,
        "gcal.work.e1": imported(
          "work",
          "e1",
          "2026-12-05T09:00:00-08:00",
          "2026-12-05T10:00:00-08:00",
        ),
      }),
      dayBead("2026-12-06"),
    ]);

  it("keeps the length when only the start moves, and the other fields", async () => {
    const { run, beads } = seed();
    const r = await run(
      "change",
      "dentist",
      "--day",
      "2026-12-05",
      "--start",
      "2026-12-05T17:00",
      ...LA,
    );
    expect(r.data.result).toBe("changed");
    expect(JSON.parse(beads()["day-2026-12-05"]?.metadata["cal.dentist"] ?? "")).toEqual({
      title: "Dentist",
      start: "2026-12-05T17:00:00-08:00",
      end: "2026-12-05T18:30:00-08:00",
      description: "bring forms",
      colorId: "5",
    });
  });

  it("moves to another day by setting the new key first, then removing the old one", async () => {
    const { run, beads, writes } = seed();
    const r = await run(
      "change",
      "dentist",
      "--day",
      "2026-12-05",
      "--start",
      "2026-12-06T09:00",
      ...LA,
    );
    expect(r.data).toMatchObject({ result: "moved", day: "2026-12-06", fromDay: "2026-12-05" });
    const [first, second] = writes();
    expect(first?.args.slice(0, 2)).toEqual(["update", "day-2026-12-06"]);
    expect(first?.args).toContain("--set-metadata");
    expect(second?.args).toEqual([
      "update",
      "day-2026-12-05",
      "--unset-metadata",
      "cal.dentist",
      "--actor",
      "calendar-axi",
    ]);
    expect(beads()["day-2026-12-05"]?.metadata["gcal.work.e1"]).toBeDefined();
    expect(Object.keys(beads()["day-2026-12-06"]?.metadata ?? {})).toEqual(["cal.dentist"]);
  });

  const move = ["change", "dentist", "--day", "2026-12-05", "--start", "2026-12-06T09:00", ...LA];

  it("refuses a move onto a day that already holds the id, writing nothing", async () => {
    const other = brainEntry("Other", "2026-12-06T10:00:00-08:00", "2026-12-06T11:00:00-08:00");
    const { run, beads, writes } = makeStore([
      dayBead("2026-12-05", { "cal.dentist": original }),
      dayBead("2026-12-06", { "cal.dentist": other }),
    ]);
    const clash = await run(...move);
    expect(clash.exitCode).toBe(2);
    expect(clash.data.error.code).toBe("ID_EXISTS");
    expect(writes()).toHaveLength(0);
    expect(beads()["day-2026-12-06"]?.metadata["cal.dentist"]).toBe(other);
    expect(beads()["day-2026-12-05"]?.metadata["cal.dentist"]).toBe(original);
  });

  it("finishes a move that stopped after the new key was set, and a repeat is unchanged", async () => {
    const first = seed();
    await first.run(...move);
    const movedValue = first.beads()["day-2026-12-06"]?.metadata["cal.dentist"] ?? "";
    const half = makeStore([
      dayBead("2026-12-05", { "cal.dentist": original }),
      dayBead("2026-12-06", { "cal.dentist": movedValue }),
    ]);
    expect((await half.run(...move)).data.result).toBe("moved");
    expect(half.beads()["day-2026-12-05"]?.metadata["cal.dentist"]).toBeUndefined();
    expect(half.beads()["day-2026-12-06"]?.metadata["cal.dentist"]).toBe(movedValue);
    const again = await half.run(...move);
    expect(again.data).toMatchObject({ result: "unchanged", day: "2026-12-06" });
    expect(half.writes()).toHaveLength(2);
  });

  it("edits the title and clears the location, and a repeat writes nothing", async () => {
    const { run, writes } = seed();
    const args = [
      "change",
      "dentist",
      "--day",
      "2026-12-05",
      "--title",
      "Dentist (new)",
      "--location",
      "",
      ...LA,
    ];
    expect((await run(...args)).data.result).toBe("changed");
    expect(writes()).toHaveLength(1);
    expect((await run(...args)).data.result).toBe("unchanged");
    expect(writes()).toHaveLength(1);
  });

  it("exits 3 for an unknown or read-only entry and 2 for an invalid result, writing nothing", async () => {
    const { run, writes } = seed();
    for (const id of ["nope", "e1"]) {
      const r = await run("change", id, "--day", "2026-12-05", "--title", "x", ...LA);
      expect(r.exitCode).toBe(3);
      expect(r.data.error.code).toBe("NOT_FOUND");
    }
    const bad = await run(
      "change",
      "dentist",
      "--day",
      "2026-12-05",
      "--end",
      "2026-12-05T10:00",
      ...LA,
    );
    expect(bad.exitCode).toBe(2);
    expect(writes()).toHaveLength(0);
  });

  it("changes an all-day entry's end, and switches it to timed only with a start", async () => {
    const { run } = makeStore([
      dayBead("2026-12-24", {
        "cal.hol": brainEntry("Holiday", "2026-12-24", "2026-12-25", { allDay: true }),
      }),
    ]);
    const longer = await run("change", "hol", "--day", "2026-12-24", "--end", "2026-12-27", ...LA);
    expect(longer.data.entry.end).toBe("2026-12-27");
    const timed = await run("change", "hol", "--day", "2026-12-24", "--timed", ...LA);
    expect(timed.exitCode).toBe(2);
    const switched = await run(
      "change",
      "hol",
      "--day",
      "2026-12-24",
      "--timed",
      "--start",
      "2026-12-24T09:00",
      ...LA,
    );
    expect(switched.data.entry).toMatchObject({
      allDay: false,
      end: "2026-12-24T10:00:00-08:00",
    });
  });

  it("names the day an entry is on when --day is wrong, and still refuses a different change", async () => {
    const { run, writes } = seed();
    const wrong = await run("change", "dentist", "--day", "2026-12-06", "--title", "x", ...LA);
    expect(wrong.exitCode).toBe(3);
    expect(wrong.data.hints[0]).toContain("It is on 2026-12-05");
    expect(writes()).toHaveLength(0);
  });

  it("checks --day: today and tomorrow work, a malformed day exits 2 not 1", async () => {
    const { run } = makeStore([dayBead("2026-12-05"), dayBead("2026-12-06")]);
    const bad = await run("change", "dentist", "--day", "2026-13-40", "--title", "x", ...LA);
    expect(bad.exitCode).toBe(2);
    expect(bad.data.error.code).toBe("VALIDATION_ERROR");
    const today = await run("change", "dentist", "--day", "today", "--title", "x", ...LA);
    expect(today.exitCode).toBe(3);
    expect(today.data.error.message).toContain("2026-12-05");
    const brainEntryDay = dayBead("2026-12-06", {
      "cal.dentist": brainEntry(
        "Dentist",
        "2026-12-06T10:00:00-08:00",
        "2026-12-06T11:00:00-08:00",
      ),
    });
    const tomorrowStore = makeStore([dayBead("2026-12-05"), brainEntryDay]);
    const tomorrow = await tomorrowStore.run(
      "change",
      "dentist",
      "--day",
      "tomorrow",
      "--title",
      "Moved",
      ...LA,
    );
    expect(tomorrow.data).toMatchObject({ result: "changed", day: "2026-12-06" });
  });

  it("rewrites an invalid entry whole, and says how when the input is not enough", async () => {
    const { run, beads } = makeStore([dayBead("2026-12-05", { "cal.broken": '{"title":"x"}' })]);
    const partial = await run("change", "broken", "--day", "2026-12-05", "--title", "Fixed", ...LA);
    expect(partial.exitCode).toBe(2);
    expect(partial.data.error.code).toBe("INVALID_ENTRY");
    expect(partial.data.hints[0]).toContain("--title <t> --start <time>");
    const full = await run(
      "change",
      "broken",
      "--day",
      "2026-12-05",
      "--title",
      "Fixed",
      "--start",
      "2026-12-05T10:00",
      ...LA,
    );
    expect(full.data.result).toBe("changed");
    expect(JSON.parse(beads()["day-2026-12-05"]?.metadata["cal.broken"] ?? "").title).toBe("Fixed");
    expect((await run("problems", "--json")).data.count).toBe(0);
  });
});

describe("times that do not exist", () => {
  it("are refused with exit 2 and write nothing, however they are spelled", async () => {
    const { run, writes } = makeStore([dayBead("2026-12-05")]);
    const bad = [
      "2026-02-30T10:00",
      "2026-12-05T24:00",
      "2026-12-05T10:60",
      "2026-02-30T10:00:00Z",
      "2026-12-05T25:00:00-08:00",
      "2026-12-05T10:00:00+24:00",
      "2026-12-05T10:00:00+05:99",
    ];
    for (const start of bad) {
      const r = await run("add", "--title", "x", "--start", start, ...LA);
      expect(r.exitCode, start).toBe(2);
      expect(r.data.error.code).toBe("VALIDATION_ERROR");
    }
    const end = await run(
      "add",
      "--title",
      "x",
      "--start",
      "2026-12-05T10:00",
      "--end",
      "2026-02-30T10:00",
      ...LA,
    );
    expect(end.exitCode).toBe(2);
    expect(writes()).toHaveLength(0);
  });

  it("leaves real edge times alone", async () => {
    const { run } = makeStore([dayBead("2028-02-29")]);
    const leap = await run(
      "add",
      "--title",
      "x",
      "--start",
      "2028-02-29T23:59:59-08:00",
      "--end",
      "2028-03-01T00:30:00-08:00",
      ...LA,
    );
    expect(leap.exitCode).toBe(0);
  });
});

describe("store failures", () => {
  it("report a failed period bead create as STORE_ERROR with a hint, not UNKNOWN", async () => {
    const { run, env } = makeStore();
    env.BRAIN_YEAR_CLI = "/usr/bin/false";
    const r = await run("add", "--title", "x", "--start", "2031-01-01T10:00", ...LA);
    expect(r.exitCode).toBe(1);
    expect(r.data.error.code).toBe("STORE_ERROR");
    expect(r.data.hints.length).toBeGreaterThan(0);
  });
});
