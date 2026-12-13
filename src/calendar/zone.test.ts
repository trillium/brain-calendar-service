// Time zone: --tz, then the live sync's sources file, then the Mac's own zone.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dayBead, makeStore, spawnCli } from "./fakes.test-helpers.js";
import { zonedInstant } from "./tz.js";

const sourcesFile = (dir: string, timeZone: string, name = "sources.json"): string => {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(
    path,
    JSON.stringify({
      timeZone,
      daysAhead: 30,
      sources: [
        { alias: "work", account: "me@example.com", calendarId: "primary", mode: "events" },
      ],
    }),
  );
  return path;
};

describe("zonedInstant", () => {
  it("spells the offset in force at that wall-clock time, across daylight saving", () => {
    const la = "America/Los_Angeles";
    expect(zonedInstant("2026-03-08T01:30", la)).toBe("2026-03-08T01:30:00-08:00");
    expect(zonedInstant("2026-03-08T03:30", la)).toBe("2026-03-08T03:30:00-07:00");
    expect(zonedInstant("2026-11-01T12:00", la)).toBe("2026-11-01T12:00:00-08:00");
    expect(zonedInstant("2026-12-05 15:00", "Asia/Kolkata")).toBe("2026-12-05T15:00:00+05:30");
  });
});

describe("working zone", () => {
  const start = ["--title", "x", "--start", "2026-12-05T23:30", "--json"];

  it("takes --tz first, then the sources file, then the Mac's zone", async () => {
    const { run, dir, beads } = makeStore();
    const sources = sourcesFile(dir, "Asia/Tokyo");
    const flag = await run("add", ...start, "--tz", "America/New_York", "--sources", sources);
    expect(flag.data.entry.start).toBe("2026-12-05T23:30:00-05:00");
    const file = await run("add", ...start, "--sources", sources);
    expect(file.data.entry.start).toBe("2026-12-05T23:30:00+09:00");
    expect(Object.keys(beads())).toContain("day-2026-12-05");
  });

  it("refuses an unknown zone with exit 2", async () => {
    const { run } = makeStore([dayBead("2026-12-05")]);
    const r = await run("show", "--tz", "Mars/Olympus", "--json");
    expect(r.exitCode).toBe(2);
    expect(r.data.hints[0]).toContain("IANA");
  });

  it("reads the sources file under the HOME it is given, not the real home folder", async () => {
    const { run, dir } = makeStore();
    sourcesFile(join(dir, ".config/brain-calendar"), "Asia/Tokyo", "import-sources.json");
    const r = await run("add", "--title", "x", "--start", "2026-12-05T23:30", "--json");
    expect(r.data.entry.start).toBe("2026-12-05T23:30:00+09:00");
  });

  it("falls back to the Mac's own zone, which TZ sets for the process", () => {
    const { env } = makeStore();
    const out = spawnCli(
      { ...env, TZ: "Asia/Kolkata" },
      "add",
      "--title",
      "x",
      "--start",
      "2026-12-05T23:30",
      "--json",
    );
    expect(JSON.parse(out.out).entry.start).toBe("2026-12-05T23:30:00+05:30");
  });

  it("reports a broken sources file with a hint, and an unscoped problems never reads it", async () => {
    const { run, dir } = makeStore();
    const bad = join(dir, "broken.json");
    writeFileSync(bad, "{ not json");
    const r = await run("show", "--sources", bad, "--json");
    expect(r.exitCode).toBe(1);
    expect(r.data.error.code).toBe("CONFIG_ERROR");
    expect(r.data.hints[0]).toContain("--tz");
    expect((await run("problems", "--sources", bad, "--json")).exitCode).toBe(0);
  });
});
