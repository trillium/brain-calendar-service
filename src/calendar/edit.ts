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
    "Pick a start on another day, or change the entry that is already there",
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

export const changeEntry = async (
  deps: EditDeps,
  id: string,
  day: string,
  input: FieldInput,
): Promise<EditResult> => {
  checkId(id);
  const metadata = await deps.days.read(dayIdOf(day));
  const old = metadata?.[keyOf(id)];
  if (old === undefined) {
    throw new CalendarError("NOT_FOUND", `no entry ${id} on ${day}`, [
      `Find it: calendar-axi show --day ${day}`,
      "Entries imported from Google (gcal.*) are read only and cannot be changed here",
    ]);
  }
  const parsed = parseEntry(old);
  if (!parsed.ok) {
    throw new CalendarError(
      "INVALID_ENTRY",
      `entry ${id} on ${day} is not valid: ${parsed.error}`,
      ["List what is wrong: calendar-axi problems"],
    );
  }
  const fields = resolveFields(input, parsed.fields, deps.zone);
  const value = entryValue(parsed.raw, fields);
  const newDay = dayOfFields(fields, deps.zone);
  if (newDay === day && sameContent(parsed.fields, fields))
    return { result: "unchanged", id, day, entry: fields };
  if (newDay === day) {
    await put(deps, newDay, id, value);
    return { result: "changed", id, day, entry: fields };
  }
  await refuseHeld(deps, newDay, id, value);
  await put(deps, newDay, id, value);
  await deps.days.write(dayIdOf(day), {}, [keyOf(id)]);
  return { result: "moved", id, day: newDay, fromDay: day, entry: fields };
};
