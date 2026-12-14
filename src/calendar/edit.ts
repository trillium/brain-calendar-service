// Adding and changing brain-authored entries (cal.<id> keys). The only keys written.
//
// An entry lives on the day bead of the day it starts, in the working zone. A change that
// moves it to another day sets the new key first and removes the old one second, so a
// failure between the two leaves the entry twice (which `problems` shows), never lost.

import { randomBytes } from "node:crypto";
import type { DayBeadFeed, DayStore } from "../import/day-store.js";
import { dayIdOf } from "../import/entries.js";
import { type PeriodStore, provisionDays } from "../import/provision.js";
import {
  dayOfFields,
  type EntryFields,
  entryIdOf,
  entryValue,
  fingerprint,
  parseEntry,
} from "../live/entry.js";
import { badInput, CalendarError } from "./errors.js";
import { type FieldInput, resolveFields } from "./fields.js";

export interface EditDeps {
  readonly days: DayStore & DayBeadFeed;
  readonly periods: PeriodStore;
  readonly zone: string;
}

interface EditResult {
  readonly result: "created" | "changed" | "moved" | "unchanged";
  readonly id: string;
  readonly day: string;
  readonly fromDay?: string;
  readonly entry: EntryFields;
}

const keyOf = (id: string): string => `cal.${id}`;

const checkId = (id: string): string => {
  if (entryIdOf(keyOf(id)) === undefined) {
    throw badInput(`entry id ${id} is not valid`, "Use 1 to 64 letters, digits or _");
  }
  return id;
};

const mintId = (): string => `c${randomBytes(8).toString("hex")}`;

const sameContent = (a: EntryFields, b: EntryFields): boolean => fingerprint(a) === fingerprint(b);

/** Where an id is held now, if anywhere: one full read of the day beads. */
const holder = async (days: DayBeadFeed, id: string) => {
  const beads = await days.updatedAfter(undefined);
  return beads.find((b) => keyOf(id) in b.metadata);
};

/**
 * A plain add has no id to repeat, so a retry (a timed-out day update may have landed) would
 * add a second copy. The same content already on the start day is that retry: answer with its id.
 * Someone who really wants an identical twin passes their own --id.
 */
const sameEntryOnDay = async (
  deps: EditDeps,
  day: string,
  fields: EntryFields,
): Promise<string | undefined> => {
  const metadata = (await deps.days.read(dayIdOf(day))) ?? {};
  for (const [key, value] of Object.entries(metadata)) {
    const id = entryIdOf(key);
    if (id === undefined) continue;
    const parsed = parseEntry(value);
    if (parsed.ok && sameContent(parsed.fields, fields)) return id;
  }
  return undefined;
};

const put = async (deps: EditDeps, day: string, id: string, value: string): Promise<void> => {
  await provisionDays(deps.periods, [day]);
  await deps.days.write(dayIdOf(day), { [keyOf(id)]: value }, []);
};

/**
 * A move must not overwrite another entry with this id. The same value already there is a
 * move that stopped half way (new key set, old not yet removed): finishing it is safe.
 */
const refuseHeld = async (deps: EditDeps, day: string, id: string, value: string) => {
  const there = (await deps.days.read(dayIdOf(day)))?.[keyOf(id)];
  if (there === undefined || there === value) return;
  throw new CalendarError("ID_EXISTS", `entry ${id} already exists on ${day}`, [
    `Look at it: calendar-axi show --day ${day}`,
    `Two entries cannot share an id: pick another start day, or the owner removes one copy: day update day-${day} --unset-metadata cal.${id}`,
  ]);
};

export const addEntry = async (
  deps: EditDeps,
  input: FieldInput,
  wantedId: string | undefined,
): Promise<EditResult> => {
  const fields = resolveFields(input, undefined, deps.zone);
  const day = dayOfFields(fields, deps.zone);
  const value = entryValue({}, fields);
  if (wantedId === undefined) {
    const twin = await sameEntryOnDay(deps, day, fields);
    if (twin !== undefined) return { result: "unchanged", id: twin, day, entry: fields };
    const id = mintId();
    await put(deps, day, id, value);
    return { result: "created", id, day, entry: fields };
  }
  const id = checkId(wantedId);
  const held = await holder(deps.days, id);
  if (held !== undefined) {
    const existing = parseEntry(held.metadata[keyOf(id)] ?? "");
    const heldDay = held.id.replace(/^day-/, "");
    if (existing.ok && heldDay === day && sameContent(existing.fields, fields)) {
      return { result: "unchanged", id, day, entry: fields };
    }
    throw new CalendarError("ID_EXISTS", `entry ${id} already exists on ${heldDay}`, [
      `Change it: calendar-axi change ${id} --day ${heldDay} ...`,
      "Or add with a new --id, or leave --id out to have one made",
    ]);
  }
  await put(deps, day, id, value);
  return { result: "created", id, day, entry: fields };
};

/**
 * The entry is not on --day. A move that already happened is not an error when asking for it
 * again: if the entry sits on the day this change would put it, and nothing would differ, it is
 * unchanged. Otherwise say where the entry is.
 */
const missingOnDay = async (
  deps: EditDeps,
  id: string,
  day: string,
  input: FieldInput,
): Promise<EditResult> => {
  const held = await holder(deps.days, id);
  const heldDay = held?.id.replace(/^day-/, "");
  const parsed = parseEntry(held?.metadata[keyOf(id)] ?? "");
  if (heldDay !== undefined && parsed.ok) {
    const fields = resolveFields(input, parsed.fields, deps.zone);
    if (dayOfFields(fields, deps.zone) === heldDay && sameContent(parsed.fields, fields)) {
      return { result: "unchanged", id, day: heldDay, entry: fields };
    }
  }
  throw new CalendarError("NOT_FOUND", `no entry ${id} on ${day}`, [
    heldDay === undefined
      ? `Find it: calendar-axi show --day ${day}`
      : `It is on ${heldDay}: calendar-axi change ${id} --day ${heldDay} ...`,
    "Entries imported from Google (gcal.*) are read only and cannot be changed here",
  ]);
};

/** An invalid entry can only be replaced whole: the input must make a valid entry alone. */
const rewritten = (
  deps: EditDeps,
  id: string,
  day: string,
  input: FieldInput,
  why: string,
): EntryFields => {
  try {
    return resolveFields(input, undefined, deps.zone);
  } catch (error) {
    if (!(error instanceof CalendarError)) throw error;
    throw new CalendarError("INVALID_ENTRY", `entry ${id} on ${day} is not valid: ${why}`, [
      `Rewrite it whole: calendar-axi change ${id} --day ${day} --title <t> --start <time> [--end <time>]`,
      error.message,
    ]);
  }
};

export const changeEntry = async (
  deps: EditDeps,
  id: string,
  day: string,
  input: FieldInput,
): Promise<EditResult> => {
  checkId(id);
  const metadata = await deps.days.read(dayIdOf(day));
  const old = metadata?.[keyOf(id)];
  if (old === undefined) return missingOnDay(deps, id, day, input);
  const parsed = parseEntry(old);
  const fields = parsed.ok
    ? resolveFields(input, parsed.fields, deps.zone)
    : rewritten(deps, id, day, input, parsed.error);
  const value = entryValue(parsed.ok ? parsed.raw : {}, fields);
  const newDay = dayOfFields(fields, deps.zone);
  if (parsed.ok && newDay === day && sameContent(parsed.fields, fields)) {
    return { result: "unchanged", id, day, entry: fields };
  }
  if (newDay === day) {
    await put(deps, newDay, id, value);
    return { result: "changed", id, day, entry: fields };
  }
  await refuseHeld(deps, newDay, id, value);
  await put(deps, newDay, id, value);
  await deps.days.write(dayIdOf(day), {}, [keyOf(id)]);
  return { result: "moved", id, day: newDay, fromDay: day, entry: fields };
};
