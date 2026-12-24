// The launchd job that watches the live sync (scripts/live-watch.mts). Interval-run and
// separate from the live job so that a dead or hung sync is still noticed.

import { isAbsolute, join } from "node:path";
import { nodeScript } from "./node-script.js";
import { renderPlist } from "./plist.js";

interface WatchConfig {
  readonly labelPrefix: string;
  readonly repoDir: string;
  readonly logDir: string;
  readonly watchIntervalSeconds?: number;
  /** Absolute path of an executable run as `<cmd> <subject> <body>` to deliver an alert. */
  readonly alertCommand?: string;
}

export const watchJob = (c: WatchConfig, binPath: string) => {
  const label = `${c.labelPrefix}.live-watch`;
  return {
    label,
    fileName: `${label}.plist`,
    plist: renderPlist({
      label,
      args: ["/usr/bin/env", ...nodeScript("scripts/live-watch.mts")],
      env: {
        PATH: binPath,
        ...(c.alertCommand === undefined ? {} : { LIVE_ALERT_COMMAND: c.alertCommand }),
      },
      workingDirectory: c.repoDir,
      stdout: join(c.logDir, "live-watch.out.log"),
      stderr: join(c.logDir, "live-watch.err.log"),
      schedule: c.watchIntervalSeconds ?? 300,
    }),
  };
};

const MIN_WATCH_SECONDS = 60;

/** `fail` builds the error to throw, so the caller keeps its own error type. */
export const validateWatch = (
  c: { alertCommand?: string; watchIntervalSeconds?: number },
  fail: (message: string) => Error,
): void => {
  if (c.alertCommand !== undefined && !isAbsolute(c.alertCommand)) {
    throw fail(`alertCommand must be an absolute path: ${c.alertCommand}`);
  }
  if ((c.watchIntervalSeconds ?? MIN_WATCH_SECONDS) < MIN_WATCH_SECONDS) {
    throw fail(`watchIntervalSeconds must be at least ${MIN_WATCH_SECONDS}`);
  }
};
