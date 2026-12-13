// Time zone and calendar-date arithmetic for calendar-axi.
//
// The zone comes from --tz, then the live sync's sources file when present, then the
// Mac's own zone, so an entry added here lands on the same local day the live sync uses.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadSources } from "../import/sources.js";
import { badInput, CalendarError } from "./errors.js";

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const NAIVE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;
const OFFSET = /(Z|[+-](\d{2}):(\d{2}))$/i;

const isZone = (zone: string): boolean => {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

const defaultSourcesPath = (env: NodeJS.ProcessEnv): string =>
  env.CALENDAR_IMPORT_SOURCES ??
  join(env.HOME ?? homedir(), ".config/brain-calendar/import-sources.json");

interface ZoneInput {
  readonly flag: string | undefined;
  readonly sourcesFlag: string | undefined;
  readonly env: NodeJS.ProcessEnv;
}

export const resolveZone = ({ flag, sourcesFlag, env }: ZoneInput): string => {
  if (flag !== undefined) {
    if (!isZone(flag))
      throw badInput(`unknown time zone ${flag}`, "Use an IANA name such as America/Los_Angeles");
    return flag;
  }
  const path = sourcesFlag ?? defaultSourcesPath(env);

  if (existsSync(path)) return sourcesZone(path);
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
};

const sourcesZone = (path: string): string => {
  try {
    return loadSources(path).timeZone;
  } catch (error) {
    throw new CalendarError(
      "CONFIG_ERROR",
      String(error instanceof Error ? error.message : error),
      [
        "Pass --tz <zone> (for example America/Los_Angeles) to skip the sources file",
        `Or fix the file at ${path}`,
      ],
    );
  }
};

export const isDate = (s: string): boolean => {
  const m = DATE.exec(s);
  if (m === null) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === s;
};

export const addDays = (date: string, n: number): string => {
  const m = DATE.exec(date);
  if (m === null) throw badInput(`not a date: ${date}`, "Use YYYY-MM-DD");
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + n))
    .toISOString()
    .slice(0, 10);
};

export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export const localDate = (instant: Date, zone: string): string =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);

/** How far the zone is ahead of UTC at an instant, in milliseconds. */
const offsetMs = (zone: string, at: number): number => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(new Date(at));
  const n = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
  const local = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second"));
  return local - Math.floor(at / 1000) * 1000;
};

const pad = (n: number): string => String(n).padStart(2, "0");

const offsetText = (ms: number): string => {
  const mins = Math.round(Math.abs(ms) / 60_000);
  return `${ms < 0 ? "-" : "+"}${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`;
};

/** An RFC 3339 instant for a wall-clock time in the zone, offset included. */
export const zonedInstant = (wall: string, zone: string): string | undefined => {
  const m = NAIVE.exec(wall);
  if (m === null) return undefined;
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? "0"].map(Number) as number[];
  if (!isDate(`${m[1]}-${m[2]}-${m[3]}`) || !clockOk(h as number, mi as number, s as number)) {
    return undefined;
  }
  const asUtc = Date.UTC(y as number, (mo as number) - 1, d as number, h, mi, s);
  const first = asUtc - offsetMs(zone, asUtc);
  const offset = offsetMs(zone, asUtc - offsetMs(zone, first));
  const text = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${pad(s as number)}`;
  return `${text}${offsetText(offset)}`;
};

const clockOk = (h: number, m: number, sec: number): boolean => h < 24 && m < 60 && sec < 60;

/** A real RFC 3339 time: a calendar date that exists, a clock that exists, an offset in range. */
export const isRfc3339 = (s: string): boolean => {
  const m = /^(\d{4}-\d{2}-\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/i.exec(
    s,
  );
  if (m === null || !isDate(m[1] as string)) return false;
  const off = OFFSET.exec(s);
  const offsetOk = off?.[2] === undefined || (Number(off[2]) < 24 && Number(off[3]) < 60);
  return clockOk(Number(m[2]), Number(m[3]), Number(m[4])) && offsetOk;
};

export const hasOffset = (s: string): boolean => OFFSET.test(s);
