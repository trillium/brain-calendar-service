// Time zone: --tz, then the live sync's sources file, then the Mac's own zone.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dayBead, makeStore } from "./fakes.test-helpers.js";
import { zonedInstant } from "./tz.js";

const sourcesFile = (dir: string, timeZone: string): string => {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "sources.json");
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
    const mac = await run("add", ...start, "--sources", join(dir, "absent.json"));
    expect(mac.data.entry.start).toBe(
      zonedInstant("2026-12-05T23:30", Intl.DateTimeFormat().resolvedOptions().timeZone),
    );
    expect(Object.keys(beads())).toContain("day-2026-12-05");
  });

  it("refuses an unknown zone with exit 2", async () => {
    const { run } = makeStore([dayBead("2026-12-05")]);
    const r = await run("show", "--tz", "Mars/Olympus", "--json");
    expect(r.exitCode).toBe(2);
    expect(r.data.hints[0]).toContain("IANA");
  });
});
