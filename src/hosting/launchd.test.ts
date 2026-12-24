import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildJobs, type HostConfig, HostConfigError } from "./launchd.js";

const base: HostConfig = {
  labelPrefix: "com.example.bcs",
  repoDir: "/srv/bcs",
  binDirs: ["/opt/homebrew/bin"],
  doltDataDir: "/srv/bcs-data/dolt",
  doltPort: 3399,
  mcpPort: 3398,
  mcpTokenFile: "/srv/secrets/mcp-token",
  gogEnvFile: "/srv/secrets/gog-env",
  gogAccount: "me@example.com",
  logDir: "/srv/logs",
  calendars: ["7"],
  syncIntervalSeconds: 300,
  live: false,
};

const job = (config: HostConfig, suffix: string) => {
  const found = buildJobs(config).find((j) => j.label.endsWith(suffix));
  if (!found) throw new Error(`no job ${suffix}`);
  return found;
};

// Reads back what launchd would run from a plist renderPlist wrote: argv, env and cwd.
const unescapeXml = (v: string) =>
  v
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
const strings = (xml: string) =>
  [...xml.matchAll(/<string>(.*?)<\/string>/g)].map((m) => unescapeXml(m[1] ?? ""));
const section = (plist: string, key: string, end: string) =>
  plist.split(`<key>${key}</key>`)[1]?.split(end)[0] ?? "";
const launch = (plist: string) => {
  const env = section(plist, "EnvironmentVariables", "</dict>");
  const names = [...env.matchAll(/<key>(.*?)<\/key>/g)].map((m) => m[1] ?? "");
  const values = strings(env);
  return {
    argv: strings(section(plist, "ProgramArguments", "</array>")),
    env: Object.fromEntries(names.map((name, i) => [name, values[i] ?? ""])),
    cwd: strings(section(plist, "WorkingDirectory", "\n"))[0] ?? "",
  };
};

describe("the job set", () => {
  it("is dolt, mcp, and one sync job per calendar", () => {
    const labels = buildJobs({ ...base, calendars: ["7", "cal-9"] }).map((j) => j.label);
    expect(labels).toEqual([
      "com.example.bcs.dolt",
      "com.example.bcs.mcp",
      "com.example.bcs.sync.7",
      "com.example.bcs.sync.9",
    ]);
  });

  it("emits no sync job when no calendar is named", () => {
    expect(buildJobs({ ...base, calendars: [] })).toHaveLength(2);
  });

  it("names each file after its label", () => {
    for (const j of buildJobs(base)) expect(j.fileName).toBe(`${j.label}.plist`);
  });
});

describe("safety defaults", () => {
  it("sync jobs are read-only dry-runs unless live is set", () => {
    expect(job(base, ".sync.7").plist).toContain("<string>--dry-run</string>");
    expect(job({ ...base, live: true }, ".sync.7").plist).not.toContain("--dry-run");
  });

  it("never puts a secret in a plist: only the token file path, never its content", () => {
    const text = buildJobs(base)
      .map((j) => j.plist)
      .join("\n");
    expect(text).toContain("MCP_AUTH_TOKEN_FILE");
    expect(text).not.toMatch(/MCP_AUTH_TOKEN<|GOG_KEYRING_PASSWORD|KEYRING/);
  });

  it("binds the MCP server and Dolt to loopback", () => {
    expect(job(base, ".mcp").plist).toContain("<key>MCP_HTTP_HOST</key><string>127.0.0.1</string>");
    expect(job(base, ".dolt").plist).toContain("<string>-H</string><string>127.0.0.1</string>");
  });

  it("gives the MCP job no Dolt setting and no dolt command", () => {
    const plist = job(base, ".mcp").plist;
    expect(plist).not.toContain("CALENDAR_DB_");
    expect(plist).not.toContain("dolt");
    expect(plist).toContain("mcp:http");
  });

  it("starts argv with env or bash, never a bare program launchd cannot find", () => {
    const live: HostConfig = { ...base, importSourcesFile: "/srv/sources.json" };
    expect(job(base, ".dolt").plist).toContain("<array><string>/usr/bin/env</string>");
    expect(job(base, ".mcp").plist).toContain("<array><string>/usr/bin/env</string>");
    expect(job(base, ".sync.7").plist).toContain("<array><string>/bin/bash</string>");
    expect(job(live, ".live").plist).toContain("<array><string>/bin/bash</string>");
    expect(job(live, ".live-watch").plist).toContain("<array><string>/usr/bin/env</string>");
  });

  it("sources gog's env file before exec, passing the path as an argument", () => {
    const plist = job(base, ".sync.7").plist;
    expect(plist).toContain("set -a; . &quot;$1&quot;; set +a; shift; exec &quot;$@&quot;");
    expect(plist).toContain("<string>/srv/secrets/gog-env</string>");
  });
});

describe("scheduling", () => {
  it("keeps servers alive and runs sync on an interval", () => {
    expect(job(base, ".dolt").plist).toContain("<key>KeepAlive</key><true/>");
    expect(job(base, ".mcp").plist).toContain("<key>KeepAlive</key><true/>");
    const sync = job(base, ".sync.7").plist;
    expect(sync).toContain("<key>StartInterval</key><integer>300</integer>");
    expect(sync).not.toContain("KeepAlive");
  });

  it("puts the bin dirs on the job's PATH", () => {
    expect(job(base, ".mcp").plist).toContain("/opt/homebrew/bin:/usr/bin:/bin");
  });
});

describe("validation", () => {
  it.each([
    ["a relative repo dir", { repoDir: "bcs" }],
    ["a relative token file", { mcpTokenFile: "token" }],
    ["a relative bin dir", { binDirs: ["bin"] }],
    ["no bin dirs", { binDirs: [] }],
    ["an account that is not an address", { gogAccount: "me" }],
    ["an interval under a minute", { syncIntervalSeconds: 5 }],
    ["a calendar id that is not an id", { calendars: ["1; rm -rf /"] }],
    ["a label with a space", { labelPrefix: "com.example bcs" }],
    ["the same port twice", { mcpPort: 3399 }],
  ])("rejects %s", (_name, override) => {
    expect(() => buildJobs({ ...base, ...override })).toThrow(HostConfigError);
  });

  it("escapes XML metacharacters so a path cannot break out of the plist", () => {
    const plist = job({ ...base, repoDir: '/srv/a&b"<c>' }, ".mcp").plist;
    expect(plist).toContain("/srv/a&amp;b&quot;&lt;c&gt;");
    expect(plist).not.toContain("a&b");
  });
});

describe.skipIf(process.platform !== "darwin")("plutil", () => {
  it("accepts every generated plist as well-formed", () => {
    const dir = mkdtempSync(join(tmpdir(), "launchd-"));
    for (const j of buildJobs({ ...base, calendars: ["7", "cal-9"], live: true })) {
      const file = join(dir, j.fileName);
      writeFileSync(file, j.plist);
      expect(execFileSync("plutil", ["-lint", file], { encoding: "utf8" })).toContain("OK");
    }
  });

  it("rejects a plist this test breaks on purpose, so the check can fail", () => {
    const file = join(mkdtempSync(join(tmpdir(), "launchd-")), "bad.plist");
    writeFileSync(file, job(base, ".mcp").plist.replace("</dict>\n</plist>", "</plist>"));
    expect(spawnSync("plutil", ["-lint", file]).status).not.toBe(0);
  });
});

describe("the live sync job", () => {
  const withLive: HostConfig = {
    ...base,
    importSourcesFile: "/srv/secrets/import-sources.json",
    writeAllowlistFile: "/srv/secrets/write-allowlist.json",
  };

  it("exists only when a sources file is given, and replaces the interval import", () => {
    expect(buildJobs(base).some((j) => j.label.endsWith(".live"))).toBe(false);
    const labels = buildJobs(withLive).map((j) => j.label);
    expect(labels).toContain("com.example.bcs.live");
    expect(labels.some((l) => l.endsWith(".import"))).toBe(false);
  });

  it("runs calendar:live kept alive, after sourcing gog's env file", () => {
    const plist = job(withLive, ".live").plist;
    expect(launch(plist).argv.join(" ")).toContain(
      "node --import tsx scripts/calendar-live.mts --sources /srv/secrets/import-sources.json",
    );
    expect(plist).toContain("<string>/srv/secrets/write-allowlist.json</string>");
    expect(plist).toContain("<string>/srv/secrets/gog-env</string>");
    expect(plist).toContain("<key>KeepAlive</key><true/>");
    expect(plist).not.toContain("StartInterval");
    expect(plist).not.toContain("--poll-seconds");
  });

  // A job started through `pnpm run` waits on pnpm's user-wide lock (node-script.ts).
  it("starts the live sync and its watcher with node, never through pnpm", () => {
    for (const suffix of [".live", ".live-watch"]) {
      const { argv } = launch(job(withLive, suffix).plist);
      expect(argv).toContain("node");
      expect(argv).not.toContain("pnpm");
    }
  });

  it("passes the poll interval only when one is given", () => {
    const plist = job({ ...withLive, pollSeconds: 30 }, ".live").plist;
    for (const v of ["--poll-seconds", "30"]) expect(plist).toContain(`<string>${v}</string>`);
  });

  it("carries no secret and no delete switch", () => {
    const plist = job({ ...withLive, live: true }, ".live").plist;
    for (const flag of ["MCP_AUTH_TOKEN_FILE", "GOG_KEYRING_PASSWORD", "deletes", "sync:once"]) {
      expect(plist).not.toContain(flag);
    }
  });

  it("rejects relative paths and a too-short poll", () => {
    expect(() => buildJobs({ ...withLive, importSourcesFile: "sources.json" })).toThrow(
      HostConfigError,
    );
    expect(() => buildJobs({ ...withLive, writeAllowlistFile: "allow.json" })).toThrow(
      HostConfigError,
    );
    expect(() => buildJobs({ ...withLive, pollSeconds: 1 })).toThrow(HostConfigError);
  });

  it("passes plutil -lint", () => {
    if (process.platform !== "darwin") return;
    const dir = mkdtempSync(join(tmpdir(), "bcs-live-"));
    const file = join(dir, "live.plist");
    writeFileSync(file, job({ ...withLive, pollSeconds: 30 }, ".live").plist);
    expect(execFileSync("plutil", ["-lint", file], { encoding: "utf8" })).toContain("OK");
  });
});

describe("live sync watch job", () => {
  const live: HostConfig = { ...base, importSourcesFile: "/srv/sources.json" };

  it("is added with the live job and runs on an interval, not kept alive", () => {
    const watch = job(live, ".live-watch");
    expect(launch(watch.plist).argv).toEqual([
      "/usr/bin/env",
      "node",
      "--import",
      "tsx",
      "scripts/live-watch.mts",
    ]);
    expect(watch.plist).toContain("<key>StartInterval</key><integer>300</integer>");
    expect(watch.plist).not.toContain("<key>KeepAlive</key>");
  });

  it("is absent without a live sync, and passes the alert command by path", () => {
    expect(buildJobs(base).some((j) => j.label.endsWith(".live-watch"))).toBe(false);
    const withCmd = job({ ...live, alertCommand: "/srv/alert.sh" }, ".live-watch");
    expect(withCmd.plist).toContain("<key>LIVE_ALERT_COMMAND</key><string>/srv/alert.sh</string>");
  });

  it("starts the watcher's script as launchd would: its argv, env and directory only", () => {
    const stateDir = mkdtempSync(join(tmpdir(), "bcs-watch-"));
    const here: HostConfig = {
      ...live,
      repoDir: process.cwd(),
      binDirs: [dirname(process.execPath)],
      alertCommand: "/usr/bin/true",
    };
    const { argv, env, cwd } = launch(job(here, ".live-watch").plist);
    const [program = "", ...rest] = argv;
    const run = spawnSync(program, [...rest, "--state-dir", stateDir], {
      cwd,
      env,
      encoding: "utf8",
    });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toMatch(/ live:watch problems=\d+ alerts=\d+\n$/);
  });

  it("rejects a relative alert command and a too-short interval", () => {
    expect(() => buildJobs({ ...live, alertCommand: "alert.sh" })).toThrow(HostConfigError);
    expect(() => buildJobs({ ...live, watchIntervalSeconds: 10 })).toThrow(HostConfigError);
  });
});
