// launchd job definitions for running the service on an always-on Mac.
//
// Pure functions: they turn a HostConfig into plist text and touch no disk and no
// launchd. scripts/launchd-gen.mts writes the files; installing them is a human
// step documented in docs/hosting.md.
//
// argv[0] is /usr/bin/env or bash, never a bare program name: launchd resolves a
// bare name against its own PATH, not the job's, so `node` or `pnpm` would not be found.
// env and bash both read the job's PATH, which is built from HostConfig.binDirs.
//
// Four kinds of job:
//   dolt    the service's own Dolt server, restarted if it dies
//   mcp     the bearer-protected HTTP MCP entry, restarted if it dies.
//           It talks to the day command on PATH, not to Dolt, so it carries no
//           CALENDAR_DB_* variable and does not wait on the dolt job.
//   sync    one job per calendar, run on an interval (not kept alive)
//   live    the always-on two-way calendar sync (calendar:live), restarted if it
//           dies, when a sources file is given; it replaces the interval import
//
// Secrets never appear in a plist. The MCP token is a file path; gog's keyring
// variables are sourced from a file at run time. A plist is readable by anyone
// who can read the user's LaunchAgents directory, so a value placed in one is
// effectively public to that machine.

import { isAbsolute, join } from "node:path";
import { nodeScript } from "./node-script.js";
import { renderPlist } from "./plist.js";
import { validateWatch, watchJob } from "./watch-job.js";

export interface HostConfig {
  /** Label namespace, e.g. `com.example.brain-calendar`. Reverse-DNS, no spaces. */
  readonly labelPrefix: string;
  /** Absolute path of the repo checkout the jobs run in. */
  readonly repoDir: string;
  /** Absolute directory holding node, pnpm, dolt and gog; becomes the jobs' PATH. */
  readonly binDirs: readonly string[];
  /** Absolute path of the Dolt data directory. */
  readonly doltDataDir: string;
  readonly doltPort: number;
  readonly mcpPort: number;
  /** Absolute path of the 0600 file holding the MCP bearer token. */
  readonly mcpTokenFile: string;
  /** Absolute path of the file that exports gog's keyring variables. */
  readonly gogEnvFile: string;
  /** The Google account address passed to gog. */
  readonly gogAccount: string;
  readonly logDir: string;
  /** Registered calendar ids to sync, one job each. */
  readonly calendars: readonly string[];
  readonly syncIntervalSeconds: number;
  /** Sync jobs only READ and plan unless this is true. */
  readonly live: boolean;
  /** Absolute path of the import sources file; no live sync job without one. */
  readonly importSourcesFile?: string;
  /** Absolute path of the write allowlist the live sync pushes under. */
  readonly writeAllowlistFile?: string;
  /** How often each calendar is read by its sync token. */
  readonly pollSeconds?: number;
  /** Seconds between health checks of the live sync; the watch job is added with the live job. */
  readonly watchIntervalSeconds?: number;
  /** Absolute path of the executable that delivers an alert (see scripts/live-watch.mts). */
  readonly alertCommand?: string;
}

interface Job {
  readonly label: string;
  readonly fileName: string;
  readonly plist: string;
}

export class HostConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HostConfigError";
  }
}

const MIN_INTERVAL_SECONDS = 60;
const MIN_POLL_SECONDS = 5;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9.-]*$/;
const CALENDAR_ID = /^(cal-)?[1-9][0-9]{0,17}$/;

const requireAbsolute = (name: string, value: string): void => {
  if (!isAbsolute(value)) throw new HostConfigError(`${name} must be an absolute path: ${value}`);
};

const validateHostConfig = (c: HostConfig): void => {
  if (!LABEL.test(c.labelPrefix)) throw new HostConfigError(`bad labelPrefix: ${c.labelPrefix}`);
  for (const [name, value] of Object.entries({
    repoDir: c.repoDir,
    doltDataDir: c.doltDataDir,
    mcpTokenFile: c.mcpTokenFile,
    gogEnvFile: c.gogEnvFile,
    logDir: c.logDir,
  })) {
    requireAbsolute(name, value);
  }
  if (c.binDirs.length === 0) throw new HostConfigError("binDirs must name at least one directory");
  for (const dir of c.binDirs) requireAbsolute("binDirs entry", dir);
  if (!c.gogAccount.includes("@")) throw new HostConfigError("gogAccount must be an address");
  if (c.syncIntervalSeconds < MIN_INTERVAL_SECONDS) {
    throw new HostConfigError(`syncIntervalSeconds must be at least ${MIN_INTERVAL_SECONDS}`);
  }
  for (const id of c.calendars) {
    if (!CALENDAR_ID.test(id)) throw new HostConfigError(`bad calendar id: ${id}`);
  }
  if (c.doltPort === c.mcpPort) throw new HostConfigError("doltPort and mcpPort must differ");
  validateLive(c);
};

const validateLive = (c: HostConfig): void => {
  if (c.importSourcesFile !== undefined) requireAbsolute("importSourcesFile", c.importSourcesFile);
  if (c.writeAllowlistFile !== undefined) {
    requireAbsolute("writeAllowlistFile", c.writeAllowlistFile);
  }
  validateWatch(c, (m) => new HostConfigError(m));
  if ((c.pollSeconds ?? MIN_POLL_SECONDS) < MIN_POLL_SECONDS) {
    throw new HostConfigError(`pollSeconds must be at least ${MIN_POLL_SECONDS}`);
  }
};

const common = (c: HostConfig, name: string) => ({
  workingDirectory: c.repoDir,
  stdout: join(c.logDir, `${name}.out.log`),
  stderr: join(c.logDir, `${name}.err.log`),
});

const jobPath = (c: HostConfig): string => [...c.binDirs, "/usr/bin", "/bin"].join(":");

const baseEnv = (c: HostConfig): Record<string, string> => ({
  PATH: jobPath(c),
  CALENDAR_DB_HOST: "127.0.0.1",
  CALENDAR_DB_PORT: String(c.doltPort),
});

const doltJob = (c: HostConfig): Job => {
  const label = `${c.labelPrefix}.dolt`;
  return {
    label,
    fileName: `${label}.plist`,
    plist: renderPlist({
      label,
      args: [
        "/usr/bin/env",
        "dolt",
        "sql-server",
        "-H",
        "127.0.0.1",
        "-P",
        String(c.doltPort),
        "--data-dir",
        c.doltDataDir,
      ],
      env: baseEnv(c),
      ...common(c, "dolt"),
      schedule: "keepAlive",
    }),
  };
};

const mcpJob = (c: HostConfig): Job => {
  const label = `${c.labelPrefix}.mcp`;
  return {
    label,
    fileName: `${label}.plist`,
    plist: renderPlist({
      label,
      args: ["/usr/bin/env", "pnpm", "run", "--silent", "mcp:http"],
      env: {
        PATH: jobPath(c),
        MCP_AUTH_TOKEN_FILE: c.mcpTokenFile,
        MCP_HTTP_HOST: "127.0.0.1",
        MCP_HTTP_PORT: String(c.mcpPort),
      },
      ...common(c, "mcp"),
      schedule: "keepAlive",
    }),
  };
};

// `exec "$@"` after sourcing the env file keeps the keyring variables out of the
// plist and out of the process arguments; bash is the interpreter so the
// `set -a` export form in ~/.config/gog/env behaves as documented.
const SOURCE_THEN_EXEC = 'set -a; . "$1"; set +a; shift; exec "$@"';

const syncJob = (c: HostConfig, calendar: string): Job => {
  const label = `${c.labelPrefix}.sync.${calendar.replace(/^cal-/, "")}`;
  const sync = ["pnpm", "run", "--silent", "sync:once", "--calendar", calendar];
  return {
    label,
    fileName: `${label}.plist`,
    plist: renderPlist({
      label,
      args: [
        "/bin/bash",
        "-c",
        SOURCE_THEN_EXEC,
        "bash",
        c.gogEnvFile,
        ...sync,
        ...(c.live ? [] : ["--dry-run"]),
      ],
      env: { ...baseEnv(c), GOG_ACCOUNT: c.gogAccount },
      ...common(c, `sync-${calendar.replace(/^cal-/, "")}`),
      schedule: c.syncIntervalSeconds,
    }),
  };
};

// The live sync reads Google through gog and reads and writes brain day beads
// through the date-keyed store CLIs (`day`, `month`, `quarter`, `year`), so binDirs
// must hold gog and those wrappers. Its only Google writes go to the one calendar
// on the write allowlist; the allowlist is a host file, never a flag here.
const liveFlags = (c: HostConfig): string[] => [
  ...(c.writeAllowlistFile === undefined ? [] : ["--allowlist", c.writeAllowlistFile]),
  ...(c.pollSeconds === undefined ? [] : ["--poll-seconds", String(c.pollSeconds)]),
];

const liveJob = (c: HostConfig, sourcesFile: string): Job => {
  const label = `${c.labelPrefix}.live`;
  const live = nodeScript("scripts/calendar-live.mts", "--sources", sourcesFile);
  return {
    label,
    fileName: `${label}.plist`,
    plist: renderPlist({
      label,
      args: ["/bin/bash", "-c", SOURCE_THEN_EXEC, "bash", c.gogEnvFile, ...live, ...liveFlags(c)],
      env: { PATH: jobPath(c) },
      ...common(c, "live"),
      schedule: "keepAlive",
    }),
  };
};

export const buildJobs = (config: HostConfig): Job[] => {
  validateHostConfig(config);
  return [
    doltJob(config),
    mcpJob(config),
    ...config.calendars.map((calendar) => syncJob(config, calendar)),
    ...(config.importSourcesFile === undefined
      ? []
      : [liveJob(config, config.importSourcesFile), watchJob(config, jobPath(config))]),
  ];
};
