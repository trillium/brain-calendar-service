// Day beads on demand: the chain a date needs, and creating only what is missing.

import { describe, expect, it } from "vitest";
import type { CliRunner } from "../adapters/beads/day-store.js";
import { createBeadsPeriodStore } from "../adapters/beads/period-store.js";
import { type PeriodStore, periodChain, provisionDays } from "./provision.js";

describe("the period chain", () => {
  it("names each bead the way the existing ones are named", () => {
    expect(periodChain("2027-01-01")).toEqual([
      { kind: "year", id: "year-2027", date: "2027", title: "2027" },
      {
        kind: "quarter",
        id: "quarter-2027-q1",
        date: "2027-q1",
        title: "2027 Q1 (Jan-Mar)",
        parent: "year-2027",
      },
      {
        kind: "month",
        id: "month-2027-01",
        date: "2027-01",
        title: "2027-01 January",
        parent: "quarter-2027-q1",
      },
      {
        kind: "day",
        id: "day-2027-01-01",
        date: "2027-01-01",
        title: "2027-01-01 Fri",
        parent: "month-2027-01",
      },
    ]);
    expect(periodChain("2026-12-31").map((b) => b.title)).toEqual([
      "2026",
      "2026 Q4 (Oct-Dec)",
      "2026-12 December",
      "2026-12-31 Thu",
    ]);
  });
});

describe("provisioning", () => {
  const memory = (have: string[]) => {
    const created: string[] = [];
    const store: PeriodStore = {
      existing: async (_k, ids) => new Set(ids.filter((id) => have.includes(id))),
      create: async (bead) => {
        created.push(bead.id);
      },
    };
    return { store, created };
  };

  it("creates parents before children, once each", async () => {
    const { store, created } = memory([
      "year-2026",
      "quarter-2026-q4",
      "month-2026-12",
      "day-2026-12-31",
    ]);
    expect(await provisionDays(store, ["2026-12-31", "2027-01-01", "2027-01-02"])).toEqual(created);
    expect(created).toEqual([
      "year-2027",
      "quarter-2027-q1",
      "month-2027-01",
      "day-2027-01-01",
      "day-2027-01-02",
    ]);
  });

  it("creates nothing when everything exists, and nothing on a dry run", async () => {
    const full = memory(periodChain("2026-12-01").map((b) => b.id));
    expect(await provisionDays(full.store, ["2026-12-01"])).toEqual([]);
    const dry = memory([]);
    expect(await provisionDays(dry.store, ["2027-01-01"], true)).toHaveLength(4);
    expect(dry.created).toEqual([]);
  });
});

describe("the beads period store", () => {
  it("asks each store CLI which ids exist and creates with --date, the parent and the service actor", async () => {
    const calls: { kind: string; args: string[] }[] = [];
    const store = createBeadsPeriodStore((kind) => {
      const run: CliRunner = async (args) => {
        calls.push({ kind, args: [...args] });
        return { code: 0, stdout: JSON.stringify([{ id: "month-2027-01" }]), stderr: "" };
      };
      return run;
    });
    expect([...(await store.existing("month", ["month-2027-01", "month-2027-02"]))]).toEqual([
      "month-2027-01",
    ]);
    await store.create(periodChain("2027-01-01")[3] as never);
    expect(calls[1]).toEqual({
      kind: "day",
      args: [
        "create",
        "--date",
        "2027-01-01",
        "--title",
        "2027-01-01 Fri",
        "--actor",
        "brain-calendar-service",
        "--deps",
        "parent-child:month-2027-01",
        "--silent",
      ],
    });
  });

  it("fails loudly when a store cannot be read or a bead cannot be made", async () => {
    const store = createBeadsPeriodStore(() => async () => ({
      code: 1,
      stdout: "",
      stderr: "boom",
    }));
    await expect(store.existing("year", ["year-2027"])).rejects.toThrow(/boom/);
    await expect(store.create(periodChain("2027-01-01")[0] as never)).rejects.toThrow(/boom/);
  });
});
