// PeriodStore backed by brain's date-keyed store CLIs (`year`, `quarter`, `month`,
// `day`: bd wrappers whose stores set create.id-pattern, so `create --date` mints
// the canonical id and refuses a second bead for the same period).
//
// execFile with an argv array, never a shell. Every create is attributed to the
// service through --actor, so brain's audit trail says who made the bead.

import type { PeriodKind, PeriodStore } from "../../import/provision.js";
import { type CliRunner, SERVICE_ACTOR } from "./day-store.js";

export class PeriodStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PeriodStoreError";
  }
}

const idsOf = (stdout: string): Set<string> => {
  const parsed: unknown = JSON.parse(stdout);
  if (!Array.isArray(parsed)) throw new PeriodStoreError("store list did not return an array");
  return new Set(parsed.map((row) => String((row as { id?: unknown }).id)));
};

export const createBeadsPeriodStore = (
  runnerFor: (kind: PeriodKind) => CliRunner,
  actor: string = SERVICE_ACTOR,
): PeriodStore => ({
  async existing(kind, ids) {
    if (ids.length === 0) return new Set();
    const result = await runnerFor(kind)([
      "list",
      "--json",
      "-n",
      "0",
      "--all",
      "--id",
      ids.join(","),
    ]);
    if (result.code !== 0) {
      throw new PeriodStoreError(`${kind} list failed (${result.code}): ${result.stderr.trim()}`);
    }
    try {
      return idsOf(result.stdout);
    } catch (error) {
      throw new PeriodStoreError(`${kind} list: unreadable output (${String(error)})`);
    }
  },
  async create(bead) {
    const args = ["create", "--date", bead.date, "--title", bead.title, "--actor", actor];
    if (bead.parent !== undefined) args.push("--deps", `parent-child:${bead.parent}`);
    const result = await runnerFor(bead.kind)([...args, "--silent"]);
    if (result.code !== 0) {
      throw new PeriodStoreError(`${bead.kind} create ${bead.id} failed: ${result.stderr.trim()}`);
    }
  },
});
