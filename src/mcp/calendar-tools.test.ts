// The MCP tools and calendar-axi answer the same records, over the same throwaway
// day store (BRAIN_DAY_CLI). Source: the approved rebuild, writes = edit.

import { describe, expect, it } from "vitest";
import { brainEntry, dayBead, imported, makeStore } from "../calendar/fakes.test-helpers.js";
import { openCalendar } from "../calendar/session.js";
import { dispatch, TOOLS } from "./tools.js";

const NOW = new Date("2026-12-05T20:00:00Z");
const TZ = "America/Los_Angeles";

const sessionOf = (env: NodeJS.ProcessEnv) => ({
  env,
  now: () => NOW,
  open: (zone: string) => openCalendar(env, zone),
});

const seed = () =>
  makeStore([
    dayBead("2026-12-13", {
      "cal.dentist": brainEntry(
        "Dentist",
        "2026-12-13T15:00:00-08:00",
        "2026-12-13T16:00:00-08:00",
      ),
      "gcal.work.ev1": imported(
        "work",
        "ev1",
        "2026-12-13T10:00:00-08:00",
        "2026-12-13T11:00:00-08:00",
      ),
    }),
  ]);

const dentist = {
  day: "2026-12-13",
  id: "dentist",
  source: "brain",
  mode: "edit",
  title: "Dentist",
  start: "2026-12-13T15:00:00-08:00",
  end: "2026-12-13T16:00:00-08:00",
  allDay: false,
  description: "",
  location: "",
};

const visit = {
  day: "2026-12-13",
  id: "ev1",
  source: "work",
  mode: "read-only",
  title: "ev ev1",
  start: "2026-12-13T10:00:00-08:00",
  end: "2026-12-13T11:00:00-08:00",
  allDay: false,
  description: "",
  location: "",
};

describe("the tool list", () => {
  it("is the edit set, with no cancel tool", () => {
    expect(TOOLS.map((tool) => tool.name)).toEqual([
      "calendar_read",
      "calendar_problems",
      "calendar_add",
      "calendar_change",
    ]);
  });
});

describe("reads", () => {
  it("returns the same record calendar-axi show prints", async () => {
    const { env, run } = seed();
    const cli = await run("show", "--day", "2026-12-13", "--tz", TZ, "--json");
    const mcp = await dispatch(sessionOf(env), "calendar_read", { day: "2026-12-13", tz: TZ });
    expect(cli.data).toEqual({
      tz: TZ,
      from: "2026-12-13",
      to: "2026-12-13",
      entries: [visit, dentist],
    });
    expect(mcp).toEqual(cli.data);
  });

  it("returns the same problems record, including the fix hint", async () => {
    const { env, run } = makeStore([dayBead("2026-12-13", { "cal.broken": "not json" })]);
    const cli = await run("problems", "--day", "2026-12-13", "--tz", TZ, "--json");
    const mcp = await dispatch(sessionOf(env), "calendar_problems", {
      day: "2026-12-13",
      tz: TZ,
    });
    expect(cli.data).toEqual({
      scope: "2026-12-13..2026-12-13",
      count: 1,
      problems: [{ kind: "invalid", day: "2026-12-13", id: "broken", detail: "value is not JSON" }],
      hints: [
        "invalid: rewrite it whole: calendar-axi change broken --day 2026-12-13 " +
          "--title <t> --start <time> [--end <time>]",
      ],
    });
    expect(mcp).toEqual(cli.data);
  });

  it("refuses two windows with the command's validation error and writes nothing", async () => {
    const { env, run, writes } = seed();
    const cli = await run(
      "show",
      "--day",
      "2026-12-13",
      "--week",
      "2026-12-13",
      "--tz",
      TZ,
      "--json",
    );
    expect(cli.exitCode).toBe(2);
    expect(cli.data).toEqual({
      error: {
        code: "VALIDATION_ERROR",
        message: "give only one of --day, --week, --month or --from/--to",
      },
      hints: ["Pick one window"],
    });
    await expect(
      dispatch(sessionOf(env), "calendar_read", { day: "2026-12-13", week: "2026-12-13", tz: TZ }),
    ).rejects.toMatchObject({ message: "give only one of --day, --week, --month or --from/--to" });
    expect(writes()).toHaveLength(0);
  });
});

describe("writes", () => {
  it("adds and moves a cal.* entry through the day command, with the shared actor", async () => {
    const { env, writes, beads } = seed();
    const added = await dispatch(sessionOf(env), "calendar_add", {
      tz: TZ,
      id: "run",
      title: "Run",
      start: "2026-12-13T07:00",
      minutes: 45,
    });
    expect(added).toEqual({
      result: "created",
      id: "run",
      day: "2026-12-13",
      entry: {
        title: "Run",
        start: "2026-12-13T07:00:00-08:00",
        end: "2026-12-13T07:45:00-08:00",
        allDay: false,
        description: "",
        location: "",
      },
    });
    const moved = await dispatch(sessionOf(env), "calendar_change", {
      id: "run",
      day: "2026-12-13",
      tz: TZ,
      start: "2026-12-14T07:00",
    });
    expect(moved).toEqual({
      result: "moved",
      id: "run",
      day: "2026-12-14",
      fromDay: "2026-12-13",
      entry: {
        title: "Run",
        start: "2026-12-14T07:00:00-08:00",
        end: "2026-12-14T07:45:00-08:00",
        allDay: false,
        description: "",
        location: "",
      },
    });
    expect(beads()["day-2026-12-13"]?.metadata["cal.run"]).toBeUndefined();
    expect(beads()["day-2026-12-14"]?.metadata["cal.run"]).toContain('"title":"Run"');
    const keys = writes().flatMap((call) =>
      call.args.flatMap((arg, index) =>
        call.args[index - 1] === "--set-metadata" || call.args[index - 1] === "--unset-metadata"
          ? [arg]
          : [],
      ),
    );
    expect(keys.every((key) => key.startsWith("cal."))).toBe(true);
    expect(
      writes().every((call) => {
        const at = call.args.indexOf("--actor");
        return call.args[at + 1] === "calendar-axi";
      }),
    ).toBe(true);
  }, 20_000);

  it("refuses an id that already exists and leaves the entry as it was", async () => {
    const { env, beads } = seed();
    const before = beads()["day-2026-12-13"]?.metadata["cal.dentist"];
    await expect(
      dispatch(sessionOf(env), "calendar_add", {
        tz: TZ,
        id: "dentist",
        title: "Other",
        start: "2026-12-13T09:00",
      }),
    ).rejects.toMatchObject({
      code: "ID_EXISTS",
      message: "entry dentist already exists on 2026-12-13",
    });
    expect(beads()["day-2026-12-13"]?.metadata["cal.dentist"]).toBe(before);
  });
});
