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
    ]);
  });

  it("refuses anything that is not a day bead id", async () => {
    const { run, calls } = fake(0, "[]");
    await expect(createBeadsDayStore(run).read("task-abc")).rejects.toThrow(/not a day bead/);
    expect(calls).toEqual([]);
  });
});
