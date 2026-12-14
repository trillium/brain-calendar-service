// Request rules calendar-axi and the MCP tools both apply, so a later edit cannot
// make the two disagree. An unknown name is the command's unknown-flag refusal.

import { badInput } from "./errors.js";
import { localDate } from "./tz.js";
import { dateOf } from "./window.js";

const MINUTES = /^[1-9]\d{0,5}$/;

/** 1 to 999999. A longer or non-numeric value is the same refusal the command prints. */
export const minutesOf = (raw: string | number | undefined): number | undefined => {
  if (raw === undefined) return undefined;
  const text = String(raw);
  if (!MINUTES.test(text)) throw badInput(`--minutes ${text} is not a whole number of minutes`);
  return Number(text);
};

export const refuseAddDay = (present: boolean): void => {
  if (present) throw badInput("add has no --day", "Give --start; the day follows it");
};

export const changeDay = (day: string, now: Date, zone: string): string =>
  dateOf(day, localDate(now, zone), "day");

/**
 * An unscoped problems names no time, so it must not read the sources file.
 * The zone handed to the session is unused on that path.
 */
export const zoneForProblems = (scoped: boolean, resolve: () => string): string =>
  scoped ? resolve() : "UTC";

/** A name the command does not know. The message matches `unknown flag --name`. */
export const refuseUnknown = (args: unknown, known: readonly string[]): void => {
  if (args === null || typeof args !== "object" || Array.isArray(args)) return;
  for (const key of Object.keys(args)) {
    if (!known.includes(key)) {
      throw badInput(`unknown flag --${key}`, "Run calendar-axi --help to see the flags");
    }
  }
};
