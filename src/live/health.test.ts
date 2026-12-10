// Intent: the brain-calendar.live job must alert a person on a real outage or a stopped
// sync, and stay quiet on the transient errors it retries itself (BRCS-4: ~50 recovered
// failed steps a day on mini0, 915 of 923 reconciles passing).
import { describe, expect, it } from "vitest";
import { decideAlerts, EMPTY_ALERT_STATE } from "./alerting.js";
import { evaluate, parseStatus } from "./health.js";

const now = new Date("2026-12-10T22:00:00Z");
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
const status = (over: { at?: string; lastRun?: Record<string, string>; errors?: number }) =>
  parseStatus(
    JSON.stringify({
      at: over.at ?? ago(0.5),
      lastRun: over.lastRun ?? { reconcile: ago(10), brain: ago(0.1), "pull work": ago(0.2) },
      counters: { errors: over.errors ?? 0 },
      recentErrors: Array.from({ length: Math.min(over.errors ?? 0, 3) }, () => ({
        at: ago(1),
        step: "pull work",
        message: "TLS handshake timeout",
      })),
    }),
  );

describe("evaluate", () => {
  it("is healthy with recovered errors on record", () => {
    expect(evaluate(status({ errors: 50 }), now)).toEqual([]);
  });

  it("flags a status file nobody has written for 20 minutes as stopped", () => {
    const problems = evaluate(status({ at: ago(20) }), now);
    expect(problems.map((p) => p.key)).toEqual(["stopped"]);
  });

  it("flags a reconcile that has not succeeded for 50 minutes, with the last error", () => {
    const problems = evaluate(
      status({ lastRun: { reconcile: ago(50), brain: ago(0.1) }, errors: 3 }),
      now,
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]?.message).toContain("50 min");
    expect(problems[0]?.message).toContain("TLS handshake timeout");
  });

  it("flags one calendar that stopped being read while the others are fine", () => {
    const lastRun = {
      reconcile: ago(5),
      brain: ago(0.1),
      "pull work": ago(30),
      "pull home": ago(0.1),
    };
    expect(evaluate(status({ lastRun }), now).map((p) => p.key)).toEqual(["poll:pull work"]);
  });

  it("flags a missing or malformed status file", () => {
    expect(evaluate(parseStatus(undefined), now).map((p) => p.key)).toEqual(["no-status"]);
    expect(evaluate(parseStatus("{not json"), now).map((p) => p.key)).toEqual(["no-status"]);
  });

  it("flags a reconcile that has never succeeded", () => {
    expect(evaluate(status({ lastRun: { brain: ago(0.1) } }), now).map((p) => p.key)).toEqual([
      "reconcile",
    ]);
  });
});

describe("decideAlerts", () => {
  const stuck = [{ key: "stopped", message: "stopped" }];
  const repeat = 120 * 60_000;

  it("alerts once when a problem appears, then stays quiet until the repeat time", () => {
    const first = decideAlerts(EMPTY_ALERT_STATE, stuck, now, repeat, "mini0");
    expect(first.messages).toHaveLength(1);
    const later = new Date(now.getTime() + 5 * 60_000);
    expect(decideAlerts(first.next, stuck, later, repeat, "mini0").messages).toEqual([]);
    const muchLater = new Date(now.getTime() + repeat);
    expect(decideAlerts(first.next, stuck, muchLater, repeat, "mini0").messages).toHaveLength(1);
  });

  it("sends one recovery message when the problems clear, then nothing", () => {
    const first = decideAlerts(EMPTY_ALERT_STATE, stuck, now, repeat, "mini0");
    const cleared = decideAlerts(first.next, [], now, repeat, "mini0");
    expect(cleared.messages.map((m) => m.subject)).toEqual([
      "Brain calendar live sync recovered (mini0)",
    ]);
    expect(decideAlerts(cleared.next, [], now, repeat, "mini0").messages).toEqual([]);
  });

  it("says nothing while healthy", () => {
    expect(decideAlerts(EMPTY_ALERT_STATE, [], now, repeat, "mini0").messages).toEqual([]);
  });
});
