// DayStore backed by the brain `day` store CLI (a bd wrapper that already knows
// which shared Dolt server and database the day store lives in).
//
// execFile with an argv array, never a shell: event titles come from outside.
// A bead that does not exist is `null`, not an error, so the import can report
// the day as missing; any other failure is thrown.

import { execFile } from "node:child_process";
import type { DayStore } from "../../import/day-store.js";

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

const metadataOf = (stdout: string): Record<string, string> => {
  const parsed: unknown = JSON.parse(stdout);
  const bead = (Array.isArray(parsed) ? parsed[0] : parsed) as { metadata?: unknown } | undefined;
  const raw = bead?.metadata;
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object") throw new DayStoreError("day bead metadata is not an object");
  return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, asText(v)]));
};

const isNotFound = (result: RunResult): boolean =>
  result.code !== 0 && /no issues found|not found/i.test(`${result.stdout}\n${result.stderr}`);

const checkId = (dayId: string): string => {
  if (!DAY_ID.test(dayId)) throw new DayStoreError(`not a day bead id: ${dayId}`);
  return dayId;
};

export const createBeadsDayStore = (run: CliRunner): DayStore => ({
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
    ];
    const result = await run(args);
    if (result.code !== 0) {
      throw new DayStoreError(
        `day update ${dayId} failed (${result.code}): ${result.stderr.trim()}`,
      );
    }
  },
});
