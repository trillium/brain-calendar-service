// The `day` store CLI adapter: argv it builds, and how it reads a bead.

import { describe, expect, it } from "vitest";
import { type CliRunner, createBeadsDayStore, DayStoreError } from "./day-store.js";

const fake = (code: number, stdout: string, stderr = "") => {
  const calls: string[][] = [];
  const run: CliRunner = async (args) => {
    calls.push([...args]);
    return { code, stdout, stderr };
  };
  return { run, calls };
};

describe("the day store adapter", () => {
  it("reads a bead's metadata as strings", async () => {
    const bead = [{ id: "day-2026-12-01", metadata: { brain_slug: "x", n: 2 } }];
    const { run, calls } = fake(0, JSON.stringify(bead));
    expect(await createBeadsDayStore(run).read("day-2026-12-01")).toEqual({
      brain_slug: "x",
      n: "2",
    });
    expect(calls[0]).toEqual(["show", "day-2026-12-01", "--json"]);
  });

  it("reads a missing bead as null", async () => {
    const { run } = fake(1, '{"error":"no issues found matching the provided IDs"}');
    expect(await createBeadsDayStore(run).read("day-2031-01-01")).toBeNull();
  });

  it("throws on any other failure", async () => {
    const { run } = fake(78, "", "beads: missing shared store host config");
    await expect(createBeadsDayStore(run).read("day-2026-12-01")).rejects.toThrow(DayStoreError);
  });

  it("throws on a store failure that mentions 'not found'", async () => {
    const { run } = fake(1, "", "Error: database not found");
    await expect(createBeadsDayStore(run).read("day-2026-12-01")).rejects.toThrow(DayStoreError);
  });

  it("sets and unsets keys in one update", async () => {
    const { run, calls } = fake(0, "");
    await createBeadsDayStore(run).write("day-2026-12-01", { "gcal.w.a": '{"t":"a=b"}' }, [
      "gcal.w.old",
    ]);
    expect(calls[0]).toEqual([
      "update",
      "day-2026-12-01",
      "--set-metadata",
      'gcal.w.a={"t":"a=b"}',
      "--unset-metadata",
      "gcal.w.old",
      "--actor",
      "brain-calendar-service",
    ]);
  });

  it("reads many day beads in one list call, dropping anything that is not a day bead", async () => {
    const rows = [
      { id: "day-2026-12-01", updated_at: "2026-12-01T00:00:00Z", metadata: { "cal.x": "{}" } },
      { id: "month-2026-12", metadata: {} },
    ];
    const { run, calls } = fake(0, JSON.stringify(rows));
    const store = createBeadsDayStore(run);
    expect(await store.many(["day-2026-12-01", "day-2026-12-02"])).toEqual([
      { id: "day-2026-12-01", updatedAt: "2026-12-01T00:00:00Z", metadata: { "cal.x": "{}" } },
    ]);
    expect(calls[0]).toEqual([
      "list",
      "--json",
      "-n",
      "0",
      "--all",
      "--id",
      "day-2026-12-01,day-2026-12-02",
    ]);
    await store.updatedAfter("2026-12-01T00:00:00Z");
    expect(calls[1]).toEqual([
      "list",
      "--json",
      "-n",
      "0",
      "--all",
      "--updated-after",
      "2026-12-01T00:00:00Z",
    ]);
    await store.updatedAfter(undefined);
    expect(calls[2]).toEqual(["list", "--json", "-n", "0", "--all"]);
  });

  it("fails a list it cannot read rather than reporting no changes", async () => {
    const { run } = fake(78, "", "beads: missing shared store host config");
    await expect(createBeadsDayStore(run).updatedAfter(undefined)).rejects.toThrow(DayStoreError);
  });

  it("refuses anything that is not a day bead id", async () => {
    const { run, calls } = fake(0, "[]");
    await expect(createBeadsDayStore(run).read("task-abc")).rejects.toThrow(/not a day bead/);
    expect(calls).toEqual([]);
  });
});
