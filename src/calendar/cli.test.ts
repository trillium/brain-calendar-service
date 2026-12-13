// The calendar-axi process as an agent runs it: output format, exit codes, help, and that
// it reaches only the day store CLI (a PATH with no gog or Google tool still works).

import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { brainEntry, dayBead, makeStore } from "./fakes.test-helpers.js";

const spawn = (env: NodeJS.ProcessEnv, ...argv: string[]) => {
  const r = spawnSync(process.execPath, ["--import", "tsx", "bin/calendar-axi.ts", ...argv], {
    env: { ...env, HOME: env.PATH ? "/nonexistent" : "" },
    encoding: "utf8",
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

const seed = () =>
  makeStore([
    dayBead("2026-12-13", {
      "cal.dentist": brainEntry(
        "Dentist",
        "2026-12-13T15:00:00-08:00",
        "2026-12-13T16:00:00-08:00",
      ),
    }),
  ]);

describe("calendar-axi process", () => {
  it("prints TOON by default and JSON with --json", () => {
    const { env } = seed();
    const toon = spawn(env, "show", "--day", "2026-12-13", "--tz", "America/Los_Angeles");
    expect(toon.code).toBe(0);
    expect(toon.out).toContain(
      "entries[1]{day,id,source,mode,title,start,end,allDay,description,location}:",
    );
    const json = spawn(env, "show", "--day", "2026-12-13", "--tz", "America/Los_Angeles", "--json");
    expect(JSON.parse(json.out).entries[0].title).toBe("Dentist");
  });

  it("exits 2 on bad input with a code and hints, in TOON too", () => {
    const { env } = seed();
    const r = spawn(env, "add", "--nope", "--tz", "UTC");
    expect(r.code).toBe(2);
    expect(r.out).toContain("code: VALIDATION_ERROR");
    expect(r.out).toContain("hints[1]");
    expect(spawn(env, "frobnicate").code).toBe(2);
  });

  it("answers --help and --version without touching the store", () => {
    const { env, calls } = seed();
    expect(spawn(env, "--help").out).toContain("usage: calendar-axi <command> [flags]");
    expect(spawn(env, "--version").out).toMatch(/^\d+\.\d+\.\d+\n$/);
    expect(calls()).toHaveLength(0);
  });

  it("writes only cal.* keys, through the day command with its own actor", () => {
    const { env, writes } = seed();
    const add = spawn(
      env,
      "add",
      "--title",
      "Run",
      "--start",
      "2026-12-13T07:00",
      "--tz",
      "America/Los_Angeles",
    );
    expect(add.code).toBe(0);
    const updates = writes().filter((c) => c.args[0] === "update");
    expect(updates).toHaveLength(1);
    const keys = updates.flatMap((c) =>
      c.args.flatMap((a, i) =>
        c.args[i - 1] === "--set-metadata" || c.args[i - 1] === "--unset-metadata" ? [a] : [],
      ),
    );
    expect(keys.every((k) => k.startsWith("cal."))).toBe(true);
    expect(updates[0]?.args.slice(-2)).toEqual(["--actor", "calendar-axi"]);
  });

  it("refuses window flags and stray words without a command, and words after show", () => {
    const { env, calls } = seed();
    const bare = spawn(env, "--day", "2026-12-13", "--tz", "UTC");
    expect(bare.code).toBe(2);
    expect(bare.out).toContain("--day needs the show or problems command");
    expect(bare.out).toContain("calendar-axi show --day");
    expect(spawn(env, "--tz", "UTC", "tomorrow").code).toBe(2);
    expect(spawn(env, "show", "tomorrow", "--tz", "UTC").code).toBe(2);
    expect(calls()).toHaveLength(0);
  });
});
