// Is the live sync healthy, judged from the status.json it writes. Pure: no disk, no clock.
//
// A person is only worth waking for a stopped or stuck sync, not for the transient
// failures the sync retries itself (TLS timeouts to Google, a slow Brain store: tens a
// day, each recovered on the next poll). So health is judged by how long ago each step
// last SUCCEEDED, never by the error counter. `lastRun` is only set when a step succeeds,
// so an outage of Google or the Brain store shows up as a growing age.

import { z } from "zod";

const statusSchema = z.object({
  at: z.string(),
  lastRun: z.record(z.string(), z.string()),
  counters: z.object({ errors: z.number() }).passthrough(),
  recentErrors: z.array(z.object({ at: z.string(), step: z.string(), message: z.string() })),
});

type LiveStatus = z.infer<typeof statusSchema>;

interface Thresholds {
  /** status.json is rewritten at least every minute while the process runs. */
  readonly statusMaxAgeMs: number;
  /** The full reconcile runs every 15 minutes by default. */
  readonly reconcileMaxAgeMs: number;
  /** Brain is checked every 3 s, each Google calendar every 15 s. */
  readonly pollMaxAgeMs: number;
}

const DEFAULT_THRESHOLDS: Thresholds = {
  statusMaxAgeMs: 5 * 60_000,
  reconcileMaxAgeMs: 40 * 60_000,
  pollMaxAgeMs: 10 * 60_000,
};

export interface Problem {
  /** Stable key, so an alert can be sent once per problem rather than once per check. */
  readonly key: string;
  readonly message: string;
}

const minutes = (ms: number): string => `${Math.round(ms / 60_000)} min`;

/** A missing, unreadable or malformed status file is itself a problem. */
export const parseStatus = (text: string | undefined): LiveStatus | undefined => {
  if (text === undefined) return undefined;
  try {
    return statusSchema.parse(JSON.parse(text));
  } catch {
    return undefined;
  }
};

const lastError = (status: LiveStatus): string => {
  const e = status.recentErrors.at(-1);
  return e === undefined ? "" : ` Last error: ${e.step}: ${e.message.slice(0, 200)}`;
};

export const evaluate = (
  status: LiveStatus | undefined,
  now: Date,
  limits: Thresholds = DEFAULT_THRESHOLDS,
): Problem[] => {
  if (status === undefined) {
    return [{ key: "no-status", message: "status.json is missing or unreadable." }];
  }
  const age = (iso: string): number => now.getTime() - Date.parse(iso);
  const statusAge = age(status.at);
  if (!(statusAge <= limits.statusMaxAgeMs)) {
    return [
      {
        key: "stopped",
        message: `The sync has not written status for ${minutes(statusAge)}; it looks stopped or hung.`,
      },
    ];
  }
  const problems: Problem[] = [];
  const reconcile = status.lastRun.reconcile;
  if (reconcile === undefined || !(age(reconcile) <= limits.reconcileMaxAgeMs)) {
    const since =
      reconcile === undefined ? "has not yet" : `has not for ${minutes(age(reconcile))}`;
    problems.push({
      key: "reconcile",
      message: `The full reconcile ${since} succeeded.${lastError(status)}`,
    });
  }
  for (const [step, at] of Object.entries(status.lastRun)) {
    if (step === "reconcile" || age(at) <= limits.pollMaxAgeMs) continue;
    problems.push({
      key: `poll:${step}`,
      message: `Step "${step}" has not succeeded for ${minutes(age(at))}.${lastError(status)}`,
    });
  }
  return problems;
};
