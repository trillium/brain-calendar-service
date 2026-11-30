#!/usr/bin/env tsx
// calendar:import - the read-only Google-to-brain import, one run.
//
//   pnpm run calendar:import [--sources <file>] [--dry-run] [--json] [--day-cli <bin>] [--provision]
//
// Reads every calendar in the sources file through gog with --readonly, and writes
// each event onto its brain day bead (`day-YYYY-MM-DD`, through the `day` store
// CLI) as metadata keyed by source and Google event id. A rerun updates in place.
// --dry-run reads Google and the day beads and writes nothing. The sources file
// defaults to ~/.config/brain-calendar/import-sources.json; gog's keyring variables
// must be in the environment (source ~/.config/gog/env first). Exits 1 when a
// source could not be read, a day could not be written, or an event's day has no bead.
// --provision first creates any missing day bead in the window (with its month,
// quarter and year), so a window that crosses into a new year does not break. The
// always-on calendar:live does this on its own.

import { homedir } from "node:os";
import { join } from "node:path";
import { createBeadsDayStore, execCli } from "../src/adapters/beads/day-store.ts";
import { createBeadsPeriodStore } from "../src/adapters/beads/period-store.ts";
import { createGogReader } from "../src/adapters/gog/reader.ts";
import { importWindow } from "../src/import/entries.ts";
import { provisionDays } from "../src/import/provision.ts";
import { type ImportReport, runImport } from "../src/import/run.ts";
import { loadSources } from "../src/import/sources.ts";

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const value = (n: string, fallback: string) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? (args[i + 1] ?? fallback) : fallback;
};

const sourcesPath = value(
  "sources",
  process.env.CALENDAR_IMPORT_SOURCES ??
    join(homedir(), ".config/brain-calendar/import-sources.json"),
);
const dayCli = value("day-cli", process.env.BRAIN_DAY_CLI ?? "day");

const describe = (report: ImportReport): string[] => {
  const lines = [
    `window=${report.window.first}..${report.window.last} (${report.window.days} days) ` +
      `dryRun=${report.dryRun} ok=${report.ok}`,
  ];
  for (const s of report.sources) {
    lines.push(
      s.state === "read"
        ? `source ${s.alias} (${s.mode}): ${s.events} events on ${Object.keys(s.perDay).length} days`
        : `source ${s.alias} (${s.mode}): NOT READ, its entries are kept as they were: ${s.error}`,
    );
  }
  for (const d of report.days) {
    if (d.state === "unchanged" && d.wanted === 0) continue;
    const extra = d.error === undefined ? "" : `: ${d.error}`;
    lines.push(`${d.beadId} ${d.state} entries=${d.wanted} set=${d.set} unset=${d.unset}${extra}`);
  }
  const count = (state: string) => report.days.filter((d) => d.state === state).length;
  lines.push(
    `days: written=${count("written")} would-write=${count("would-write")} ` +
      `unchanged=${count("unchanged")} missing=${count("missing")} failed=${count("failed")}`,
  );
  return lines;
};

const config = loadSources(sourcesPath);
if (flag("provision")) {
  const now = new Date();
  const { days } = importWindow(now, config.timeZone, config.daysAhead);
  const store = createBeadsPeriodStore((kind) => execCli(kind === "day" ? dayCli : kind));
  const created = await provisionDays(store, days, flag("dry-run"));
  console.log(
    `calendar:import provision ${flag("dry-run") ? "would create" : "created"}: ${created.join(" ") || "nothing"}`,
  );
}
const report = await runImport({
  config,
  readerFor: (account) => createGogReader({ account }),
  dayStore: createBeadsDayStore(execCli(dayCli)),
  now: new Date(),
  dryRun: flag("dry-run"),
});

if (flag("json")) console.log(JSON.stringify(report, null, 2));
else for (const line of describe(report)) console.log(`calendar:import ${line}`);
if (!report.ok) process.exitCode = 1;
