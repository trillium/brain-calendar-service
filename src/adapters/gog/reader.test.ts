// The read-only gog reader: what argv it builds and how it reads free/busy.

import { describe, expect, it } from "vitest";
import { createGogReader } from "./reader.js";
import type { GogRunner } from "./runner.js";

const recording = (stdout: string) => {
  const calls: string[][] = [];
  const runner: GogRunner = async (args) => {
    calls.push([...args]);
    return { stdout, stderr: "" };
  };
  return { runner, calls };
};

const WINDOW = { from: "2026-11-29T00:00:00Z", to: "2027-01-01T00:00:00Z" };

describe("the gog reader", () => {
  it("has no way to write", () => {
    const reader = createGogReader({ account: "me@example.com", runner: recording("{}").runner });
    expect(Object.keys(reader).sort()).toEqual(["freeBusy", "listEvents"]);
  });

  it("asks gog for events with --readonly", async () => {
    const { runner, calls } = recording('{"events":[{"id":"a","summary":"x"}]}');
    const events = await createGogReader({ account: "me@example.com", runner }).listEvents(
      "primary",
      WINDOW,
    );
    expect(events.map((e) => e.id)).toEqual(["a"]);
    expect(calls[0]).toContain("--readonly");
    expect(calls[0]).toContain("events");
    expect(calls[0]).toContain(`--from=${WINDOW.from}`);
  });

  it("reads busy blocks with --readonly", async () => {
    const body = JSON.stringify({
      calendars: { "hats@example.com": { busy: [{ start: "s", end: "e" }] } },
    });
    const { runner, calls } = recording(body);
    const busy = await createGogReader({ account: "me@example.com", runner }).freeBusy(
      "hats@example.com",
      WINDOW,
    );
    expect(busy).toEqual([{ start: "s", end: "e" }]);
    expect(calls[0]).toEqual([
      "calendar",
      "-a",
      "me@example.com",
      "--json",
      "--no-input",
      "--readonly",
      "freebusy",
      `--from=${WINDOW.from}`,
      `--to=${WINDOW.to}`,
      "hats@example.com",
    ]);
  });

  it("fails rather than reporting an unreadable calendar as free", async () => {
    const body = JSON.stringify({
      calendars: { "hats@example.com": { errors: [{ reason: "notFound" }] } },
    });
    const reader = createGogReader({ account: "me@example.com", runner: recording(body).runner });
    await expect(reader.freeBusy("hats@example.com", WINDOW)).rejects.toThrow(/notFound/);
    await expect(reader.freeBusy("other@example.com", WINDOW)).rejects.toThrow(/missing/);
  });

  it("refuses a calendar id that gog would read as a flag", async () => {
    const reader = createGogReader({ account: "me@example.com", runner: recording("{}").runner });
    await expect(reader.freeBusy("--force", WINDOW)).rejects.toThrow(/unsafe/);
  });
});
