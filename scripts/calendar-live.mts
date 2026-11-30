#!/usr/bin/env tsx
// calendar:live - the always-on two-way calendar sync (docs/live-sync.md).
//
//   pnpm run calendar:live [--sources <file>] [--allowlist <file>] [--state-dir <dir>]
//     [--push-url https://host/path --listen-host <ip> --listen-port 8867]
//     [--poll-seconds 15] [--brain-poll-seconds 3] [--reconcile-seconds 900] [--once]
//
// Google to brain: every source calendar in the sources file, read only (gog
// --readonly), by sync token, onto brain day beads. With --push-url, Google tells the
// service when a calendar changed (events.watch) and polling slows to a safety net;
// without it, each calendar is read every --poll-seconds.
// Brain to Google: entries authored on day beads (`cal.<id>`) are pushed to the one
// source marked "push": true, and only if that calendar is on the write allowlist.
// Nothing is ever deleted on Google. --once runs one full reconcile and exits.
// gog's keyring variables must be in the environment (source ~/.config/gog/env).

import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createBeadsDayStore, execCli } from "../src/adapters/beads/day-store.ts";
import { createBeadsPeriodStore } from "../src/adapters/beads/period-store.ts";
import { createGogProvider } from "../src/adapters/gog/provider.ts";
import { createGogReader } from "../src/adapters/gog/reader.ts";
import { createGogSyncReader } from "../src/adapters/gog/sync-reader.ts";
import { createGogChannelClient } from "../src/adapters/gog/watch.ts";
import type { PeriodKind } from "../src/import/provision.ts";
import { loadSources } from "../src/import/sources.ts";
import { verifyNotification } from "../src/live/channels.ts";
import * as count from "../src/live/counting.ts";
import { createLiveEngine } from "../src/live/engine.ts";
import { createLiveService } from "../src/live/service.ts";
import { loadState, saveState } from "../src/live/state.ts";
import { startWebhook } from "../src/live/webhook.ts";
import { isWritable, loadAllowlist, writePolicy } from "../src/sync/loop/allowlist.ts";

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const value = (n: string, fallback: string) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? (args[i + 1] ?? fallback) : fallback;
};
const seconds = (n: string, fallback: number) => Number(value(n, String(fallback))) * 1000;
const log = (line: string) => console.log(`${new Date().toISOString()} calendar:live ${line}`);

const home = homedir();
const config = loadSources(
  value(
    "sources",
    process.env.CALENDAR_IMPORT_SOURCES ?? join(home, ".config/brain-calendar/import-sources.json"),
  ),
);
const allowlistPath = value(
  "allowlist",
  process.env.SYNC_WRITE_ALLOWLIST ?? join(home, ".config/brain-calendar/write-allowlist.json"),
);
const stateDir = value("state-dir", join(home, "Library/Application Support/brain-calendar/live"));
const pushUrl = value("push-url", "");
mkdirSync(stateDir, { recursive: true, mode: 0o700 });
const statePath = join(stateDir, "state.json");
const state = loadState(statePath, log);
const tokens = new Map(Object.entries(state.syncTokens));
const counters = count.zeroCounters();

const dayCli = execCli(value("day-cli", process.env.BRAIN_DAY_CLI ?? "day"));
const days = createBeadsDayStore(dayCli);
const cliFor = (kind: PeriodKind) => (kind === "day" ? dayCli : execCli(kind));
const pushSource = config.sources.find((s) => s.push === true);
const allowlist = loadAllowlist(allowlistPath);
const policy = pushSource && writePolicy(allowlist, "google", pushSource.calendarId);

const engine = createLiveEngine({
  config,
  syncReaderFor: (account) => count.countingReader(createGogSyncReader({ account }), counters),
  readerFor: (account) => createGogReader({ account }),
  feed: days,
  store: count.countingStore(days, counters),
  periods: count.countingPeriods(createBeadsPeriodStore(cliFor), counters),
  ...(pushSource && policy
    ? {
        push: {
          provider: count.countingProvider(
            createGogProvider({ account: pushSource.account }),
            counters,
          ),
          policy,
        },
      }
    : {}),
  now: () => new Date(),
  tokens,
});

const channels =
  pushUrl === ""
    ? undefined
    : {
        clientFor: (account: string) => createGogChannelClient({ account }),
        address: pushUrl,
        state,
        save: () => saveState(statePath, state),
        now: () => Date.now(),
        log,
      };

const service = createLiveService({
  engine,
  config,
  intervals: {
    brainPollMs: seconds("brain-poll-seconds", 3),
    googlePollMs: seconds("poll-seconds", channels === undefined ? 15 : 300),
    reconcileMs: seconds("reconcile-seconds", 900),
    retryMs: 60_000,
  },
  counters,
  state,
  tokens,
  saveState: () => saveState(statePath, state),
  writeStatus: (status) =>
    writeFileSync(join(stateDir, "status.json"), `${JSON.stringify(status, null, 2)}\n`),
  ...(channels === undefined ? {} : { channels }),
  log,
  now: () => new Date(),
});

const writable = pushSource !== undefined && isWritable(allowlist, "google", pushSource.calendarId);
log(
  `start sources=${config.sources.length} push=${pushSource?.alias ?? "none"} writable=${writable} ` +
    `mode=${channels === undefined ? "poll" : "push"} state=${statePath}`,
);

if (flag("once")) {
  await service.tick();
  log(`once done ${JSON.stringify(counters)}`);
  process.exit(counters.errors === 0 ? 0 : 1);
}

if (channels !== undefined) {
  const server = await startWebhook({
    host: value("listen-host", "127.0.0.1"),
    port: Number(value("listen-port", "8867")),
    path: new URL(pushUrl).pathname,
    verify: (n) => verifyNotification(state.channels, n),
    onChange: (alias) => service.notify(alias),
  });
  log(`webhook listening on ${value("listen-host", "127.0.0.1")}:${value("listen-port", "8867")}`);
  const close = () => server.close();
  process.once("SIGTERM", close);
  process.once("SIGINT", close);
}
process.once("SIGTERM", () => service.stop());
process.once("SIGINT", () => service.stop());
await service.run();
log("stopped");
process.exit(0);
