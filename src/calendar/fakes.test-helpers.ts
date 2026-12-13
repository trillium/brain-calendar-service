// A throwaway brain day store for calendar-axi tests, reached the way production reaches the
// real one: through CLI processes named by BRAIN_DAY_CLI (and BRAIN_<KIND>_CLI for the
// year, quarter and month beads). The real `day` command is never run.

import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { periodChain } from "../import/provision.js";
import { main } from "./cli.js";

const FAKE = resolve("fixtures/day/fake-day.mjs");
const KINDS = ["day", "month", "quarter", "year"] as const;

interface SeedBead {
  readonly id: string;
  readonly metadata: Record<string, string>;
}

interface FakeCall {
  readonly kind: string;
  readonly args: string[];
}

const NOW = new Date("2026-12-05T20:00:00Z");

export const makeStore = (seed: readonly SeedBead[] = []) => {
  const dir = mkdtempSync(join(tmpdir(), "calendar-axi-"));
  const store = join(dir, "store.json");
  const log = join(dir, "calls.jsonl");
  const db: Record<string, unknown> = {};
  const stamp = { updated_at: "2026-12-01T00:00:00Z", metadata: {} };
  for (const b of seed) {
    for (const p of periodChain(b.id.slice(4)))
      db[p.id] = { ...stamp, id: p.id, kind: p.kind, title: p.title };
    const kind = b.id.split("-")[0];
    db[b.id] = { ...b, kind, title: b.id, updated_at: "2026-12-01T00:00:00Z" };
  }
  writeFileSync(store, JSON.stringify(db));
  writeFileSync(log, "");
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH ?? "", HOME: dir };
  for (const kind of KINDS) {
    const bin = join(dir, kind);
    writeFileSync(
      bin,
      `#!/bin/sh\nFAKE_DAY_STORE="${store}" FAKE_DAY_LOG="${log}" exec "${process.execPath}" "${FAKE}" ${kind} "$@"\n`,
    );
    chmodSync(bin, 0o755);
    env[`BRAIN_${kind.toUpperCase()}_CLI`] = bin;
  }
  const beads = (): Record<string, { metadata: Record<string, string>; actor?: string }> =>
    JSON.parse(readFileSync(store, "utf8"));
  const calls = (): FakeCall[] =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as FakeCall);
  const writes = () => calls().filter((c) => c.args[0] === "update" || c.args[0] === "create");
  const run = async (...argv: string[]) => {
    const out = await main(argv, { env, now: () => NOW });
    return { ...out, data: out.stdout.trim().startsWith("{") ? JSON.parse(out.stdout) : undefined };
  };
  return { env, dir, beads, calls, writes, run };
};

export const dayBead = (day: string, metadata: Record<string, string> = {}): SeedBead => ({
  id: `day-${day}`,
  metadata,
});

export const brainEntry = (title: string, start: string, end: string, extra = {}): string =>
  JSON.stringify({ title, start, end, ...extra });

export const imported = (alias: string, id: string, start: string, end: string, extra = {}) =>
  JSON.stringify({ id, calendar: alias, title: `ev ${id}`, start, end, ...extra });

/** The process an agent runs, with a fixed environment (TZ and the rest come from `env`). */
export const spawnCli = (env: NodeJS.ProcessEnv, ...argv: string[]) => {
  const r = spawnSync(process.execPath, ["--import", "tsx", "bin/calendar-axi.ts", ...argv], {
    env,
    encoding: "utf8",
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
