// The pure pieces of the live sync: the conflict rule, entries, the mirror, channel checks.

import { describe, expect, it } from "vitest";
import type { ProviderEvent } from "../adapters/provider.js";
import { verifyNotification } from "./channels.js";
import { type BrainSide, decide, type GoogleSide } from "./decide.js";
import {
  dayOfFields,
  draftOf,
  entryIdOf,
  entryValue,
  fieldsOfEvent,
  fingerprint,
  parseEntry,
} from "./entry.js";
import { createBrainOriginMirror } from "./mirror.js";
import type { StoredChannel } from "./state.js";

const fields = (title: string, start = "2026-12-01T15:00:00-08:00") => ({
  title,
  start,
  end: "2026-12-01T23:30:00-08:00",
  allDay: false,
  description: "",
  location: "",
});

const brain = (title: string, changedAt = "2026-12-01T00:00:10Z"): BrainSide => ({
  fields: fields(title),
  changedAt,
});

const google = (
  title: string,
  agreed: string | undefined,
  updated = "2026-12-01T00:00:05Z",
  cancelled = false,
): GoogleSide => ({
  cancelled,
  fields: fields(title),
  agreed,
  updated,
});

describe("the conflict rule", () => {
  const A = fingerprint(fields("A"));
  it.each([
    ["no entry, no event", undefined, undefined, "none"],
    ["entry only", brain("A"), undefined, "create"],
    ["event only", undefined, google("A", A), "orphan"],
    ["event only, deleted", undefined, google("A", A, undefined, true), "none"],
    ["same content", brain("A"), google("A", undefined), "none"],
    ["brain changed", brain("B"), google("A", A), "push"],
    ["Google changed", brain("A"), google("B", A), "pull"],
    [
      "both changed, brain later",
      brain("B", "2026-12-01T00:00:10Z"),
      google("C", A, "2026-12-01T00:00:05Z"),
      "push",
    ],
    [
      "both changed, Google later",
      brain("B", "2026-12-01T00:00:01Z"),
      google("C", A, "2026-12-01T00:00:05Z"),
      "pull",
    ],
    [
      "both changed, a tie goes to Google",
      brain("B", "2026-12-01T00:00:05Z"),
      google("C", A, "2026-12-01T00:00:05Z"),
      "pull",
    ],
    ["deleted in Google, brain unchanged", brain("A"), google("A", A, undefined, true), "remove"],
    [
      "deleted in Google, brain edited later",
      brain("B", "2026-12-01T00:00:10Z"),
      google("A", A, "2026-12-01T00:00:05Z", true),
      "create",
    ],
  ] as const)("%s", (_name, b, g, want) => {
    expect(decide(b, g)).toBe(want);
  });
});

describe("brain entries", () => {
  it("only `cal.<id>` keys are entries", () => {
    expect(entryIdOf("cal.dentist_1")).toBe("dentist_1");
    expect(entryIdOf("gcal.work.x")).toBeUndefined();
    expect(entryIdOf("cal.bad-id")).toBeUndefined();
    expect(entryIdOf("brain_slug")).toBeUndefined();
  });

  it("parses timed and all-day entries and refuses broken ones", () => {
    expect(
      parseEntry('{"title":"T","start":"2026-12-01T10:00:00Z","end":"2026-12-01T11:00:00Z"}').ok,
    ).toBe(true);
    expect(
      parseEntry('{"title":"T","start":"2026-12-01","end":"2026-12-02","allDay":true}').ok,
    ).toBe(true);
    expect(
      parseEntry('{"title":"T","start":"2026-12-01T11:00:00Z","end":"2026-12-01T10:00:00Z"}').ok,
    ).toBe(false);
    expect(parseEntry('{"title":"T","start":"2026-12-01","end":"2026-12-02"}').ok).toBe(false);
    expect(parseEntry("not json").ok).toBe(false);
  });

  it("compares times as instants, so a rewritten offset is not an edit", () => {
    expect(fingerprint(fields("A", "2026-12-01T15:00:00-08:00"))).toBe(
      fingerprint(fields("A", "2026-12-01T23:00:00Z")),
    );
    expect(fingerprint(fields("A"))).not.toBe(fingerprint(fields("B")));
  });

  it("tags the Google draft with origin, entry and agreed content", () => {
    const draft = draftOf("x", fields("A"), "America/Los_Angeles");
    expect(draft.privateProperties).toEqual({
      "bcs-origin": "brain",
      "bcs-entry": "x",
      "bcs-hash": fingerprint(fields("A")),
    });
    expect(draft.timeZone).toBe("America/Los_Angeles");
  });

  it("keeps an author's own keys when Google's edit is written back", () => {
    const event: ProviderEvent = {
      id: "g",
      summary: "New",
      start: { date: "2026-12-05" },
      end: { date: "2026-12-06" },
      privateProperties: {},
    };
    const f = fieldsOfEvent(event);
    expect(JSON.parse(entryValue({ title: "Old", start: "x", end: "y", note: "mine" }, f))).toEqual(
      {
        title: "New",
        start: "2026-12-05",
        end: "2026-12-06",
        allDay: true,
        note: "mine",
      },
    );
    expect(dayOfFields(fields("A", "2026-12-01T23:30:00-08:00"), "America/Los_Angeles")).toBe(
      "2026-12-01",
    );
  });
});

describe("the brain-origin mirror", () => {
  const tagged = (id: string, entry: string, etag: string): ProviderEvent => ({
    id,
    etag,
    privateProperties: { "bcs-origin": "brain", "bcs-entry": entry },
  });

  it("recognizes a deletion stub by the event id it last saw", () => {
    const mirror = createBrainOriginMirror();
    mirror.reset([tagged("g1", "x", "e1")]);
    const stub: ProviderEvent = {
      id: "g1",
      status: "cancelled",
      etag: "e2",
      privateProperties: {},
    };
    expect(mirror.owns(stub)).toBe(true);
    expect([...mirror.apply([stub])]).toEqual(["x"]);
    expect(mirror.get("x")?.status).toBe("cancelled");
    expect(mirror.get("x")?.privateProperties["bcs-entry"]).toBe("x");
  });

  it("ignores an event it already has and events that are not brain's", () => {
    const mirror = createBrainOriginMirror();
    mirror.reset([tagged("g1", "x", "e1")]);
    expect(mirror.apply([tagged("g1", "x", "e1")]).size).toBe(0);
    expect(mirror.owns({ id: "other", privateProperties: {} })).toBe(false);
  });
});

describe("push notification checks", () => {
  const channel: StoredChannel = {
    alias: "brain",
    calendarId: "c",
    id: "bcs-brain-1",
    token: "s".repeat(64),
    resourceId: "res-1",
    expiration: 0,
  };
  const n = {
    channelId: "bcs-brain-1",
    token: "s".repeat(64),
    resourceId: "res-1",
    state: "exists",
  };

  it("accepts a notification for an open channel with its token and resource", () => {
    expect(verifyNotification([channel], n)).toEqual({ ok: true, alias: "brain", sync: false });
  });

  it.each([
    ["an unknown channel", { ...n, channelId: "other" }],
    ["a wrong token", { ...n, token: "t".repeat(64) }],
    ["no token", { ...n, token: undefined }],
    ["a different resource", { ...n, resourceId: "res-2" }],
  ])("refuses %s", (_name, bad) => {
    expect(verifyNotification([channel], bad).ok).toBe(false);
  });

  it("accepts the first sync message before the resource id is known, and marks it", () => {
    const pending = { ...channel, resourceId: "" };
    expect(verifyNotification([pending], { ...n, state: "sync" })).toEqual({
      ok: true,
      alias: "brain",
      sync: true,
    });
    expect(verifyNotification([pending], n).ok).toBe(false);
  });
});
