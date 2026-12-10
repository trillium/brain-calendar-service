#!/usr/bin/env tsx
// live:watch - check the live sync's status.json and tell a person when it is stopped or
// stuck. Run by its own launchd job on an interval, NOT inside calendar:live: a hung or
// dead sync cannot report itself.
//
//   pnpm run live:watch [--state-dir <dir>] [--notify-cmd <executable>] [--repeat-minutes 120]
//
// Delivery: the executable in --notify-cmd (or LIVE_ALERT_COMMAND) is run with the
// subject and the body as its two arguments; it is the place to post to a webhook, send
// mail or push a phone notification. Without one, a macOS notification is raised and the
// alert is only as visible as that Mac's screen. Every alert is also appended to
// alerts.log in the state directory. Exit 0 when healthy or alerted, 1 when an alert
// could not be delivered (it is then retried on the next run).

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { decideAlerts, EMPTY_ALERT_STATE, type Message } from "../src/live/alerting.ts";
import { evaluate, parseStatus } from "../src/live/health.ts";

const args = process.argv.slice(2);
const value = (n: string, fallback: string) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? (args[i + 1] ?? fallback) : fallback;
};
const stateDir = value(
  "state-dir",
  join(homedir(), "Library/Application Support/brain-calendar/live"),
);
const notifyCmd = value("notify-cmd", process.env.LIVE_ALERT_COMMAND ?? "");
const repeatMs = Number(value("repeat-minutes", "120")) * 60_000;
const alertStatePath = join(stateDir, "alert-state.json");
const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : undefined);
const now = new Date();

const deliver = (m: Message): void => {
  appendFileSync(join(stateDir, "alerts.log"), `${now.toISOString()} ${m.subject}\n${m.body}\n`);
  if (notifyCmd !== "") {
    execFileSync(notifyCmd, [m.subject, m.body], { stdio: "inherit", timeout: 30_000 });
    return;
  }
  const script =
    "on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv)\nend run";
  execFileSync("osascript", ["-e", script, m.subject, m.body.slice(0, 200)]);
};

const problems = evaluate(parseStatus(read(join(stateDir, "status.json"))), now);
const saved = read(alertStatePath);
const prior = saved === undefined ? EMPTY_ALERT_STATE : JSON.parse(saved);
const { next, messages } = decideAlerts(prior, problems, now, repeatMs, hostname());
console.log(
  `${now.toISOString()} live:watch problems=${problems.length} alerts=${messages.length}`,
);
try {
  for (const m of messages) deliver(m);
} catch (error) {
  console.error(`live:watch could not deliver an alert: ${String(error)}`);
  process.exit(1);
}
writeFileSync(alertStatePath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
