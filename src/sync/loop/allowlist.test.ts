// The write allowlist: only a listed calendar is writable, and deletes never are.

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AllowlistError,
  DENY_ALL,
  loadAllowlist,
  parseAllowlist,
  writePolicy,
} from "./allowlist.js";
import { assertPermitted, PolicyViolation } from "./policy.js";

const BRAIN = "brain@group.calendar.google.com";
const list = { provider: "google", calendars: [BRAIN], deletes: false as const };

describe("the write allowlist", () => {
  it("permits INSERT and UPDATE on a listed calendar, never DELETE", () => {
    const policy = writePolicy(list, "google", BRAIN);
    expect(() => assertPermitted(policy, BRAIN, "INSERT")).not.toThrow();
    expect(() => assertPermitted(policy, BRAIN, "UPDATE")).not.toThrow();
    expect(() => assertPermitted(policy, BRAIN, "DELETE")).toThrow(PolicyViolation);
  });

  it("permits nothing on a calendar that is not listed", () => {
    const policy = writePolicy(list, "google", "primary");
    expect(policy.permitted.size).toBe(0);
    expect(() => assertPermitted(policy, "primary", "INSERT")).toThrow(PolicyViolation);
  });

  it("permits nothing for another provider", () => {
    expect(writePolicy(list, "caldav", BRAIN).permitted.size).toBe(0);
  });

  it("denies everything when there is no file", () => {
    expect(loadAllowlist(undefined)).toEqual(DENY_ALL);
    expect(writePolicy(DENY_ALL, "google", BRAIN).permitted.size).toBe(0);
  });

  it("will not parse deletes switched on, or an unknown field", () => {
    expect(() => parseAllowlist({ ...list, deletes: true })).toThrow(AllowlistError);
    expect(() => parseAllowlist({ ...list, everything: true })).toThrow(AllowlistError);
  });

  it("reads a file, and refuses one that is missing or not JSON", () => {
    const dir = mkdtempSync(join(tmpdir(), "allowlist-"));
    const good = join(dir, "good.json");
    writeFileSync(good, JSON.stringify(list));
    expect(loadAllowlist(good)).toEqual(list);
    const bad = join(dir, "bad.json");
    writeFileSync(bad, "{");
    expect(() => loadAllowlist(bad)).toThrow(/not JSON/);
    expect(() => loadAllowlist(join(dir, "absent.json"))).toThrow(/cannot read/);
  });
});
