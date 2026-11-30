// The always-on loop's timing and status file, against a stub engine.

import { describe, expect, it } from "vitest";
import type { ImportReport } from "../import/run.js";
import { zeroCounters } from "./counting.js";
import type { LiveEngine } from "./engine.js";
import { createLiveService } from "./service.js";

const report: ImportReport = {
  ok: true,
  dryRun: false,
  window: { first: "2026-11-30", last: "2026-12-03", days: 4 },
  sources: [],
  days: [],
};

const engine: LiveEngine = {
  reconcile: async () => report,
  pullSource: async () => 0,
  pollBrain: async () => 0,
  settleDirty: async () => ({ settled: [], failed: new Map<string, unknown>() }),
  markDirty: () => undefined,
};

const setup = (reconcile: LiveEngine["reconcile"] = engine.reconcile) => {
  let ms = Date.parse("2026-11-30T17:00:00Z");
  const statuses: object[] = [];
  const service = createLiveService({
    engine: { ...engine, reconcile },
    config: {
      timeZone: "America/Los_Angeles",
      daysAhead: 3,
      sources: [{ alias: "work", account: "me@example.com", calendarId: "c", mode: "events" }],
    },
    intervals: { brainPollMs: 3_000, googlePollMs: 15_000, reconcileMs: 900_000, retryMs: 60_000 },
    counters: zeroCounters(),
    state: { version: 1, syncTokens: {} },
    tokens: new Map(),
    saveState: () => undefined,
    writeStatus: (status) => statuses.push(status),
    log: () => undefined,
    now: () => new Date(ms),
  });
  return { service, statuses, advance: (by: number) => (ms += by) };
};

describe("the live service loop", () => {
  it("sleeps until the next step is due instead of waking every 100 ms", async () => {
    const { service } = setup();
    await service.tick();
    expect(service.wait()).toBe(3_000);
  });

  it("rewrites the status file only when it changed, or once a minute", async () => {
    const { service, statuses, advance } = setup();
    await service.tick();
    expect(statuses).toHaveLength(1);
    for (let i = 0; i < 10; i += 1) {
      advance(3_000);
      await service.tick();
    }
    expect(statuses).toHaveLength(1);
    advance(31_000);
    await service.tick();
    expect(statuses).toHaveLength(2);
  });

  it("retries a failed first reconcile after 15 s, then keeps the normal interval", async () => {
    let calls = 0;
    let failing = true;
    const { service, advance } = setup(async () => {
      calls += 1;
      if (failing) throw new Error("gog not ready");
      return report;
    });
    await service.tick();
    expect(calls).toBe(1);
    advance(15_000);
    await service.tick();
    expect(calls).toBe(2);
    failing = false;
    advance(15_000);
    await service.tick();
    expect(calls).toBe(3);
    failing = true;
    advance(15_000);
    await service.tick();
    expect(calls).toBe(3);
    advance(885_000);
    await service.tick();
    expect(calls).toBe(4);
    advance(15_000);
    await service.tick();
    expect(calls).toBe(4);
  });

  it("retries a first reconcile that could not read a calendar after 15 s", async () => {
    let calls = 0;
    let googleDown = true;
    const { service, advance, statuses } = setup(async () => {
      calls += 1;
      if (!googleDown) return report;
      const failed = { alias: "work", mode: "events", state: "failed" } as const;
      const sources = [{ ...failed, perDay: {}, events: 0 }];
      return { ...report, ok: false, sources } satisfies ImportReport;
    });
    await service.tick();
    expect(statuses.at(-1)).toMatchObject({ counters: { errors: 1 } });
    googleDown = false;
    advance(15_000);
    await service.tick();
    expect(calls).toBe(2);
    advance(15_000);
    await service.tick();
    expect(calls).toBe(2);
  });
});
