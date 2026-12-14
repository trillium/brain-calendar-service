// show and problems: brief for cli-core (show lists a window, gcal.* read only, once when it
// spans days; problems lists invalid cal.* entries and ids held on two days).

import { describe, expect, it } from "vitest";
import { brainEntry, dayBead, imported, makeStore } from "./fakes.test-helpers.js";

const TZ = ["--tz", "America/Los_Angeles", "--json"];

const seed = () =>
  makeStore([
    dayBead("2026-12-05", {
      brain_slug: "keep",
      "cal.dentist": brainEntry(
        "Dentist",
        "2026-12-05T15:00:00-08:00",
        "2026-12-05T16:00:00-08:00",
      ),
      "gcal.work.e1": imported(
        "work",
        "e1",
        "2026-12-05T09:00:00-08:00",
        "2026-12-05T10:00:00-08:00",
      ),
      "gcal.work.trip": imported("work", "trip", "2026-12-05", "2026-12-08", { allDay: true }),
    }),
    dayBead("2026-12-06", {
      "gcal.work.trip": imported("work", "trip", "2026-12-05", "2026-12-08", { allDay: true }),
    }),
    dayBead("2026-12-07", {
      "gcal.work.trip": imported("work", "trip", "2026-12-05", "2026-12-08", { allDay: true }),
    }),
  ]);

describe("show", () => {
  it("marks cal.* entries editable and gcal.* entries read only with their alias", async () => {
    const { run } = seed();
    const { data, exitCode } = await run("show", "--day", "2026-12-05", ...TZ);
    expect(exitCode).toBe(0);
    expect(
      data.entries.map((e: Record<string, unknown>) => [e.id, e.source, e.mode, e.day]),
    ).toEqual([
      ["trip", "work", "read-only", "2026-12-05"],
      ["e1", "work", "read-only", "2026-12-05"],
      ["dentist", "brain", "edit", "2026-12-05"],
    ]);
  });

  it("lists a three-day imported event once across a week", async () => {
    const { run } = seed();
    const { data } = await run("show", "--week", "2026-12-05", ...TZ);
    expect(data.from).toBe("2026-11-30");
    expect(data.to).toBe("2026-12-06");
    expect(data.entries.filter((e: { id: string }) => e.id === "trip")).toHaveLength(1);
  });

  it("covers a month and a from-to window, and refuses a window that is too long", async () => {
    const { run } = seed();
    const month = await run("show", "--month", "2026-12", ...TZ);
    expect([month.data.from, month.data.to]).toEqual(["2026-12-01", "2026-12-31"]);
    expect(month.data.entries).toHaveLength(3);
    const span = await run("show", "--from", "2026-12-06", "--to", "2026-12-07", ...TZ);
    expect(span.data.entries.map((e: { id: string }) => e.id)).toEqual(["trip"]);
    const long = await run("show", "--from", "2026-01-01", "--to", "2026-12-31", ...TZ);
    expect(long.exitCode).toBe(2);
    expect(long.data.error.code).toBe("VALIDATION_ERROR");
    expect(long.data.hints.length).toBeGreaterThan(0);
  });

  it("answers the home view with today's local day", async () => {
    const { run } = seed();
    const { data } = await run("--tz", "America/Los_Angeles", "--json");
    expect(data.today).toBe("2026-12-05");
    expect(data.entries).toHaveLength(3);
  });

  it("includes tomorrow's own entries and stops there", async () => {
    const at = (d: string) => brainEntry("E", `${d}T09:00:00-08:00`, `${d}T10:00:00-08:00`);
    const { run } = makeStore([
      dayBead("2026-12-06", { "cal.tom": at("2026-12-06") }),
      dayBead("2026-12-07", { "cal.later": at("2026-12-07") }),
    ]);
    const { data } = await run("--tz", "America/Los_Angeles", "--json");
    expect(data.entries.map((e: { id: string }) => e.id)).toEqual(["tom"]);
  });
});

describe("problems", () => {
  it("lists an invalid entry, a bad key and an id held on two days, and nothing valid", async () => {
    const good = brainEntry("Ok", "2026-12-05T09:00:00-08:00", "2026-12-05T10:00:00-08:00");
    const { run } = makeStore([
      dayBead("2026-12-05", {
        "cal.ok": good,
        "cal.dup": good,
        "cal.bad": '{"title":"x"}',
        "cal.not-valid": good,
      }),
      dayBead("2026-12-06", { "cal.dup": good }),
    ]);
    const { data } = await run("problems", "--json");
    expect(
      data.problems.map((p: { kind: string; day: string; id: string }) => [p.kind, p.day, p.id]),
    ).toEqual([
      ["invalid", "2026-12-05", "bad"],
      ["duplicate", "2026-12-05", "dup"],
      ["bad_key", "2026-12-05", "not-valid"],
      ["duplicate", "2026-12-06", "dup"],
    ]);
  });

  it("is empty for a clean store", async () => {
    const { run } = seed();
    expect((await run("problems", "--json")).data.count).toBe(0);
  });

  it("gives each kind its own true fix, none of them a loop through change", async () => {
    const good = brainEntry("Ok", "2026-12-05T09:00:00-08:00", "2026-12-05T10:00:00-08:00");
    const { run } = makeStore([
      dayBead("2026-12-05", { "cal.bad": '{"title":"x"}', "cal.not-valid": good, "cal.dup": good }),
      dayBead("2026-12-06", { "cal.dup": good }),
    ]);
    const { data } = await run("problems", "--json");
    expect(data.hints).toHaveLength(3);
    expect(data.hints).toEqual([
      "invalid: rewrite it whole: calendar-axi change bad --day 2026-12-05 --title <t> --start <time> [--end <time>]",
      "duplicate: the owner keeps one copy and removes the other: day update day-2026-12-05 --unset-metadata cal.dup",
      "bad_key: this tool cannot address the key; the owner removes it: day update day-2026-12-05 --unset-metadata cal.not-valid",
    ]);
  });

  it("reads a window's beads once", async () => {
    const { run, calls } = seed();
    await run("problems", "--day", "2026-12-05", "--tz", "America/Los_Angeles", "--json");
    expect(calls().filter((c) => c.args[0] === "list")).toHaveLength(1);
  });
});
