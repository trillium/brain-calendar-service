// What an add or a change asks for, turned into one valid entry. Pure.
//
// Times typed without an offset are wall-clock times in the working zone. A change that
// moves only the start keeps the entry's length, so a moved meeting stays as long as it was.

import { type EntryFields, parseEntry } from "../live/entry.js";
import { badInput } from "./errors.js";
import { addDays, daysBetween, hasOffset, isDate, isRfc3339, zonedInstant } from "./tz.js";

const DEFAULT_MINUTES = 60;

export interface FieldInput {
  readonly title?: string | undefined;
  readonly start?: string | undefined;
  readonly end?: string | undefined;
  readonly minutes?: number | undefined;
  readonly allDay?: boolean | undefined;
  readonly description?: string | undefined;
  readonly location?: string | undefined;
}

const instantOf = (flag: string, value: string, zone: string): string => {
  if (hasOffset(value)) {
    if (!isRfc3339(value)) {
      throw badInput(
        `--${flag} ${value} is not a real time`,
        "Use a date and clock that exist, such as 2026-12-05T15:00:00-08:00",
      );
    }
    return value;
  }
  const zoned = zonedInstant(value, zone);
  if (zoned === undefined) {
    throw badInput(
      `--${flag} ${value} is not a time`,
      "Use a real YYYY-MM-DDTHH:MM (in the working zone) or a full RFC 3339 time with an offset",
      "For an all-day entry add --all-day and give dates",
    );
  }
  return zoned;
};

const dateOf = (flag: string, value: string): string => {
  if (!isDate(value)) {
    throw badInput(`--${flag} ${value} is not a date`, "An all-day entry takes YYYY-MM-DD dates");
  }
  return value;
};

const timeOf = (flag: string, value: string, allDay: boolean, zone: string): string =>
  allDay ? dateOf(flag, value) : instantOf(flag, value, zone);

const lengthOf = (base: EntryFields): number =>
  base.allDay ? daysBetween(base.start, base.end) : Date.parse(base.end) - Date.parse(base.start);

const plus = (start: string, length: number, allDay: boolean): string =>
  allDay ? addDays(start, length) : zonedWire(Date.parse(start) + length, start);

/** The instant as the start's own offset spells it, so a moved entry keeps its offset. */
const zonedWire = (instantMs: number, like: string): string => {
  const offset = /([+-]\d{2}:\d{2}|Z)$/i.exec(like)?.[1] ?? "Z";
  const shift = offset.toUpperCase() === "Z" ? 0 : sign(offset) * minutesOf(offset) * 60_000;
  const wall = new Date(instantMs + shift).toISOString().slice(0, 19);
  return `${wall}${offset}`;
};
const sign = (offset: string): number => (offset.startsWith("-") ? -1 : 1);
const minutesOf = (offset: string): number =>
  Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4, 6));

const endOf = (
  input: FieldInput,
  base: EntryFields | undefined,
  start: string,
  allDay: boolean,
  zone: string,
  moved: boolean,
): string => {
  if (input.end !== undefined) return timeOf("end", input.end, allDay, zone);
  if (input.minutes !== undefined) {
    if (allDay)
      throw badInput("--minutes does not apply to an all-day entry", "Use --end with a date");
    return plus(start, input.minutes * 60_000, false);
  }
  if (base !== undefined && !moved) return base.end;
  const sameMode = base !== undefined && base.allDay === allDay;
  const length = sameMode ? lengthOf(base) : allDay ? 1 : DEFAULT_MINUTES * 60_000;
  return plus(start, length, allDay);
};

/** The entry the input makes from the entry it edits (none for an add). */
export const resolveFields = (
  input: FieldInput,
  base: EntryFields | undefined,
  zone: string,
): EntryFields => {
  const allDay = input.allDay ?? base?.allDay ?? false;
  const modeChanged = base !== undefined && base.allDay !== allDay;
  if (input.start === undefined && (base === undefined || modeChanged)) {
    throw badInput(
      "--start is required",
      "Give the start time, for example --start 2026-12-05T15:00",
    );
  }
  const start =
    input.start === undefined
      ? (base as EntryFields).start
      : timeOf("start", input.start, allDay, zone);
  const moved = input.start !== undefined && start !== base?.start;
  const fields: EntryFields = {
    title: input.title ?? base?.title ?? "",
    start,
    end: endOf(input, base, start, allDay, zone, moved || modeChanged),
    allDay,
    description: input.description ?? base?.description ?? "",
    location: input.location ?? base?.location ?? "",
  };
  const check = parseEntry(JSON.stringify(fields));
  if (!check.ok) {
    throw badInput(`entry is not valid: ${check.error}`, "Give a title and an end after the start");
  }
  return fields;
};
