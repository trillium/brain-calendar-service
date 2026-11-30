// The incremental reader and the push-channel client: the argv they build for gog.

import { describe, expect, it } from "vitest";
import { GogError, type GogRunner } from "./runner.js";
import { createGogSyncReader, SyncTokenExpired } from "./sync-reader.js";
import { createGogChannelClient } from "./watch.js";

const scripted = (answers: (string | Error)[]) => {
  const calls: string[][] = [];
  const runner: GogRunner = async (args) => {
    calls.push([...args]);
    const next = answers.shift() ?? "{}";
    if (next instanceof Error) throw next;
    return { stdout: next, stderr: "" };
  };
  return { runner, calls };
};

const params = (call: string[] | undefined) =>
  JSON.parse(call?.[(call?.indexOf("--params") ?? 0) + 1] ?? "{}") as Record<string, unknown>;

const WINDOW = { from: "2026-11-29T00:00:00Z", to: "2027-01-02T00:00:00Z" };

describe("the incremental reader", () => {
  it("lists every page of a window read only, and keeps the sync token", async () => {
    const { runner, calls } = scripted([
      JSON.stringify({ items: [{ id: "a" }], nextPageToken: "p2" }),
      JSON.stringify({ items: [{ id: "b", status: "cancelled" }], nextSyncToken: "tok" }),
    ]);
    const page = await createGogSyncReader({ account: "me@example.com", runner }).full(
      "cal",
      WINDOW,
    );
    expect(page.events.map((e) => e.id)).toEqual(["a", "b"]);
    expect(page.nextSyncToken).toBe("tok");
    expect(calls[0]?.slice(0, 7)).toEqual([
      "api",
      "call",
      "calendar",
      "v3",
      "events.list",
      "-a",
      "me@example.com",
    ]);
    expect(calls[0]).toContain("--readonly");
    expect(params(calls[0])).toMatchObject({
      calendarId: "cal",
      timeMin: WINDOW.from,
      timeMax: WINDOW.to,
      singleEvents: true,
    });
    expect(params(calls[1])).toMatchObject({ pageToken: "p2" });
  });

  it("asks for changes by token alone", async () => {
    const { runner, calls } = scripted([JSON.stringify({ items: [], nextSyncToken: "t2" })]);
    const page = await createGogSyncReader({ account: "me@example.com", runner }).changes(
      "cal",
      "t1",
    );
    expect(page).toEqual({ events: [], nextSyncToken: "t2" });
    expect(params(calls[0])).toEqual({
      calendarId: "cal",
      syncToken: "t1",
      singleEvents: true,
      showDeleted: true,
      maxResults: 2500,
    });
  });

  it("turns Google's 410 into SyncTokenExpired, and anything else into the error it was", async () => {
    const gone = new GogError(
      "gog api call failed",
      1,
      '"reason": "fullSyncRequired", "code": 410',
    );
    const { runner } = scripted([gone, new GogError("network", 1, "timeout")]);
    const reader = createGogSyncReader({ account: "me@example.com", runner });
    await expect(reader.changes("cal", "old")).rejects.toThrow(SyncTokenExpired);
    await expect(reader.changes("cal", "old")).rejects.toThrow("network");
  });

  it("refuses an answer with no sync token rather than looping", async () => {
    const { runner } = scripted([JSON.stringify({ items: [] })]);
    await expect(
      createGogSyncReader({ account: "me@example.com", runner }).full("cal", WINDOW),
    ).rejects.toThrow(/no sync token/);
  });
});

describe("the push-channel client", () => {
  it("opens a web_hook channel with its token and keeps the resource id Google returns", async () => {
    const { runner, calls } = scripted([
      JSON.stringify({ id: "ch", resourceId: "res", expiration: "1800000000000" }),
    ]);
    const opened = await createGogChannelClient({ account: "me@example.com", runner }).watch(
      "cal",
      { id: "ch", token: "secret", expiration: 1 },
      "https://example.test/hook",
    );
    expect(opened).toEqual({
      id: "ch",
      resourceId: "res",
      token: "secret",
      calendarId: "cal",
      expiration: 1800000000000,
    });
    const call = calls[0] ?? [];
    expect(call).toContain("events.watch");
    expect(call).toContain("--allow-write");
    expect(JSON.parse(call[call.indexOf("--body") + 1] ?? "{}")).toMatchObject({
      type: "web_hook",
      address: "https://example.test/hook",
      token: "secret",
    });
  });

  it("refuses a plain-http address", async () => {
    const { runner, calls } = scripted([]);
    await expect(
      createGogChannelClient({ account: "me@example.com", runner }).watch(
        "cal",
        { id: "ch", token: "t", expiration: 1 },
        "http://x",
      ),
    ).rejects.toThrow(/https/);
    expect(calls).toEqual([]);
  });
});
