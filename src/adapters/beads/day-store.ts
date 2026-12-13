// DayStore backed by the brain `day` store CLI (a bd wrapper that already knows
// which shared Dolt server and database the day store lives in).
//
// execFile with an argv array, never a shell: event titles come from outside.
// A bead that does not exist is `null`, not an error, so the import can report
// the day as missing; any other failure is thrown.

import { execFile } from "node:child_process";
import type { DayBead, DayBeadFeed, DayStore } from "../../import/day-store.js";

/** Every write the service makes to brain is attributed to it in brain's audit trail. */
export const SERVICE_ACTOR = "brain-calendar-service";

interface RunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type CliRunner = (args: readonly string[]) => Promise<RunResult>;

const TIMEOUT_MS = 60_000;
const DAY_ID = /^day-\d{4}-\d{2}-\d{2}$/;

export const execCli =
  (bin: string): CliRunner =>
  (args) =>
    new Promise((resolve) => {
      execFile(
        bin,
        [...args],
        { encoding: "utf8", timeout: TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 },
        (err, stdout, stderr) => {
          const code = err === null ? 0 : typeof err.code === "number" ? err.code : 1;
          resolve({ code, stdout, stderr });
        },
      );
    });

export class DayStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DayStoreError";
  }
}

const asText = (value: unknown): string =>
  typeof value === "string" ? value : JSON.stringify(value);

const metadataFrom = (raw: unknown): Record<string, string> => {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object") throw new DayStoreError("day bead metadata is not an object");
  return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, asText(v)]));
};

const metadataOf = (stdout: string): Record<string, string> => {
  const parsed: unknown = JSON.parse(stdout);
  const bead = (Array.isArray(parsed) ? parsed[0] : parsed) as { metadata?: unknown } | undefined;
  return metadataFrom(bead?.metadata);
};

/** Day beads from a `list --json` answer; rows that are not day beads are dropped. */
const beadsOf = (stdout: string): DayBead[] => {
  const parsed: unknown = JSON.parse(stdout);
  if (!Array.isArray(parsed)) throw new DayStoreError("day list did not return an array");
  return parsed
    .map((row) => row as { id?: unknown; updated_at?: unknown; metadata?: unknown })
    .filter((row) => typeof row.id === "string" && DAY_ID.test(row.id))
    .map((row) => ({
      id: String(row.id),
      updatedAt: String(row.updated_at ?? ""),
      metadata: metadataFrom(row.metadata),
    }));
};

const isNotFound = (result: RunResult): boolean =>
  result.code !== 0 && /no issues found matching/i.test(`${result.stdout}\n${result.stderr}`);

const checkId = (dayId: string): string => {
  if (!DAY_ID.test(dayId)) throw new DayStoreError(`not a day bead id: ${dayId}`);
  return dayId;
};

const list = async (run: CliRunner, filter: readonly string[]): Promise<DayBead[]> => {
  const result = await run(["list", "--json", "-n", "0", "--all", ...filter]);
  if (result.code !== 0) {
    throw new DayStoreError(`day list failed (${result.code}): ${result.stderr.trim()}`);
  }
  try {
    return beadsOf(result.stdout);
  } catch (error) {
    throw new DayStoreError(`day list: unreadable output (${String(error)})`);
  }
};

export const createBeadsDayStore = (
  run: CliRunner,
  actor: string = SERVICE_ACTOR,
): DayStore & DayBeadFeed => ({
  async many(dayIds) {
    if (dayIds.length === 0) return [];
    return list(run, ["--id", dayIds.map(checkId).join(",")]);
  },
  updatedAfter: (instant) => list(run, instant === undefined ? [] : ["--updated-after", instant]),
  async read(dayId) {
    const result = await run(["show", checkId(dayId), "--json"]);
    if (isNotFound(result)) return null;
    if (result.code !== 0) {
      throw new DayStoreError(`day show ${dayId} failed (${result.code}): ${result.stderr.trim()}`);
    }
    try {
      return metadataOf(result.stdout);
    } catch (error) {
      throw new DayStoreError(`day show ${dayId}: unreadable output (${String(error)})`);
    }
  },
  async write(dayId, set, unset) {
    const args = [
      "update",
      checkId(dayId),
      ...Object.entries(set).flatMap(([k, v]) => ["--set-metadata", `${k}=${v}`]),
      ...unset.flatMap((k) => ["--unset-metadata", k]),
      "--actor",
      actor,
    ];
    const result = await run(args);
    if (result.code !== 0) {
      throw new DayStoreError(
        `day update ${dayId} failed (${result.code}): ${result.stderr.trim()}`,
      );
    }
  },
});
