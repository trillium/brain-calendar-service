// The always-on loop: when each engine step runs. One step at a time, never two.
//
//   at start, then every reconcileMs, and when the local date changes:  reconcile
//   every brainPollMs:                                                  look at brain
//   on a verified push notification, else every googlePollMs:           read that calendar
//   after every look:                                                   settle what changed
//   before a channel expires (push mode only):                          renew it
//
// A step that throws is a typed, logged failure counted in the status file, and the
// work it held is retried: a sync token only advances after its writes landed, and a
// brain entry whose write failed is settled again after retryMs.

import type { ImportReport } from "../import/run.js";
import type { ImportConfig } from "../import/sources.js";
import { type ChannelDeps, nextRenewal, renewChannels } from "./channels.js";
import type { Counters } from "./counting.js";
import type { LiveEngine } from "./engine.js";
import type { LiveState } from "./state.js";

interface Intervals {
  readonly brainPollMs: number;
  readonly googlePollMs: number;
  readonly reconcileMs: number;
  readonly retryMs: number;
}

interface ServiceDeps {
  readonly engine: LiveEngine;
  readonly config: ImportConfig;
  readonly intervals: Intervals;
  readonly counters: Counters;
  readonly state: LiveState;
  readonly tokens: Map<string, string>;
  readonly saveState: () => void;
  readonly writeStatus: (status: object) => void;
  readonly channels?: ChannelDeps;
  readonly log: (line: string) => void;
  readonly now: () => Date;
}

interface StepError {
  readonly at: string;
  readonly step: string;
  readonly kind: string;
  readonly message: string;
}

const MAX_ERRORS = 20;
const localDate = (d: Date, tz: string) => d.toLocaleDateString("en-CA", { timeZone: tz });

/** Steps on timers, each failure a typed, logged, counted record rather than a throw. */
const createStepper = (deps: ServiceDeps) => {
  const due = new Map<string, number>();
  const lastRun = new Map<string, string>();
  const errors: StepError[] = [];
  const now = () => deps.now().getTime();
  const fail = (step: string, error: unknown): void => {
    deps.counters.errors += 1;
    const kind = error instanceof Error ? error.name : "Error";
    const message = error instanceof Error ? error.message : String(error);
    errors.push({ at: deps.now().toISOString(), step, kind, message: message.slice(0, 500) });
    if (errors.length > MAX_ERRORS) errors.shift();
    deps.log(`FAILED ${step} kind=${kind}: ${message}`);
  };
  return {
    due,
    lastRun,
    errors,
    fail,
    isDue: (key: string): boolean => now() >= (due.get(key) ?? 0),
    /** Run one step and schedule its next run. */
    async step(key: string, everyMs: number, body: () => Promise<string | undefined>) {
      due.set(key, now() + everyMs);
      try {
        const summary = await body();
        lastRun.set(key, deps.now().toISOString());
        if (summary !== undefined) deps.log(`${key} ${summary}`);
      } catch (error) {
        fail(key, error);
      }
    },
    /** How long until the next step is due, between 100 ms and a minute. */
    wait: (): number => Math.max(100, Math.min(Math.min(...due.values()) - now(), 60_000)),
  };
};

const summarise = (r: ImportReport): string =>
  `ok=${r.ok} days_written=${r.days.filter((d) => d.state === "written").length} ` +
  `sources_failed=${r.sources.filter((s) => s.state !== "read").length}`;

export const createLiveService = (deps: ServiceDeps) => {
  const { engine, intervals, config } = deps;
  const steps = createStepper(deps);
  const pending = new Set<string>();
  const retry = new Set<string>();
  const watched = config.sources.filter((s) => s.mode === "events");
  let wakeUp: (() => void) | undefined;
  let stopped = false;
  let day = "";

  const pullDue = async (): Promise<void> => {
    for (const source of watched) {
      const key = `pull ${source.alias}`;
      if (!pending.has(source.alias) && !steps.isDue(key)) continue;
      const why = pending.delete(source.alias) ? "push" : "poll";
      await steps.step(key, intervals.googlePollMs, async () => {
        const written = await engine.pullSource(source.alias);
        return written === 0 && why === "poll" ? undefined : `via=${why} beads_written=${written}`;
      });
    }
  };

  const settle = async (): Promise<undefined> => {
    const { settled, failed } = await engine.settleDirty();
    for (const s of settled.filter((x) => x.action !== "none")) {
      deps.log(`entry ${s.id} ${s.action}${s.detail === undefined ? "" : ` ${s.detail}`}`);
    }
    for (const [id, error] of failed) {
      retry.add(id);
      steps.fail(`settle ${id}`, error);
    }
    return undefined;
  };

  const renewDue = async (): Promise<void> => {
    const channels = deps.channels;
    if (channels === undefined) return;
    const next = Math.min(nextRenewal(channels.state), steps.due.get("channels") ?? 0);
    if (deps.now().getTime() < next) return;
    await steps.step("channels", 60 * 60 * 1000, async () => {
      await renewChannels(channels, watched);
      return `open=${channels.state.channels.length}`;
    });
  };

  const persist = (): void => {
    const next = Object.fromEntries(deps.tokens);
    if (JSON.stringify(next) !== JSON.stringify(deps.state.syncTokens)) {
      deps.state.syncTokens = next;
      deps.saveState();
    }
    deps.writeStatus({
      at: deps.now().toISOString(),
      mode: deps.channels === undefined ? "poll" : "push",
      lastRun: Object.fromEntries(steps.lastRun),
      counters: deps.counters,
      channels: deps.state.channels.map(({ token: _t, ...c }) => c),
      recentErrors: steps.errors,
    });
  };

  const tick = async (): Promise<void> => {
    const today = localDate(deps.now(), config.timeZone);
    if (today !== day || steps.isDue("reconcile")) {
      day = today;
      await steps.step("reconcile", intervals.reconcileMs, async () =>
        summarise(await engine.reconcile()),
      );
    }
    if (steps.isDue("brain")) {
      await steps.step("brain", intervals.brainPollMs, async () => {
        const changed = await engine.pollBrain();
        return changed === 0 ? undefined : `entries_changed=${changed}`;
      });
    }
    await pullDue();
    if (steps.isDue("retry")) {
      steps.due.set("retry", deps.now().getTime() + intervals.retryMs);
      engine.markDirty(retry);
      retry.clear();
    }
    await steps.step("settle", 0, settle);
    await renewDue();
    persist();
  };

  const sleep = (): Promise<void> =>
    stopped
      ? Promise.resolve()
      : new Promise((resolve) => {
          const timer = setTimeout(done, steps.wait());
          function done() {
            clearTimeout(timer);
            resolve();
          }
          wakeUp = done;
        });

  return {
    tick,
    /** A verified push notification: read that calendar on the next pass. */
    notify(alias: string): void {
      pending.add(alias);
      wakeUp?.();
    },
    stop(): void {
      stopped = true;
      wakeUp?.();
    },
    async run(): Promise<void> {
      while (!stopped) {
        await tick();
        await sleep();
      }
    },
  };
};
