// Where every brain-authored entry (`cal.<id>` on a day bead) is, kept in memory and
// updated from the day beads brain reports as changed.
//
// `apply` returns the entry ids whose value appeared, changed or disappeared, which
// is the only thing that should make the service look at Google. A bead that was
// touched for any other reason (the Google import writing its `gcal.*` keys, a
// person editing its title) changes no entry and so wakes nothing: that is half of
// the echo guard.

import type { DayBead } from "../import/day-store.js";
import { entryIdOf, type ParsedEntry, parseEntry } from "./entry.js";

export interface IndexedEntry {
  readonly id: string;
  readonly dayId: string;
  readonly key: string;
  readonly value: string;
  readonly parsed: ParsedEntry;
  /** The bead's updated_at when this value was first seen. */
  readonly changedAt: string;
}

const toEntry = (id: string, bead: DayBead, key: string, value: string): IndexedEntry => ({
  id,
  dayId: bead.id,
  key,
  value,
  parsed: parseEntry(value),
  changedAt: bead.updatedAt,
});

/** The bead's entries, reusing the indexed one wherever its value did not change. */
const entriesOf = (bead: DayBead, before: ReadonlyMap<string, IndexedEntry>) => {
  const after = new Map<string, IndexedEntry>();
  for (const [key, value] of Object.entries(bead.metadata)) {
    const id = entryIdOf(key);
    if (id === undefined) continue;
    const prior = before.get(id);
    after.set(id, prior?.value === value ? prior : toEntry(id, bead, key, value));
  }
  return after;
};

export const createBrainIndex = () => {
  /** dayId -> entries on that bead, by entry id. */
  const beads = new Map<string, Map<string, IndexedEntry>>();

  const ids = (): Set<string> => {
    const out = new Set<string>();
    for (const entries of beads.values()) for (const id of entries.keys()) out.add(id);
    return out;
  };

  /** Replace what each bead holds; return the entry ids that changed. */
  const apply = (changed: readonly DayBead[]): Set<string> => {
    const dirty = new Set<string>();
    for (const bead of changed) {
      const before = beads.get(bead.id) ?? new Map<string, IndexedEntry>();
      const after = entriesOf(bead, before);
      for (const [id, entry] of after) if (before.get(id) !== entry) dirty.add(id);
      for (const id of before.keys()) if (!after.has(id)) dirty.add(id);
      beads.set(bead.id, after);
    }
    return dirty;
  };

  return {
    apply,
    ids,
    /** Index exactly these beads, which must be every day bead. */
    reset(all: readonly DayBead[]): Set<string> {
      const previous = ids();
      const present = new Set(all.map((b) => b.id));
      for (const id of [...beads.keys()]) if (!present.has(id)) beads.delete(id);
      const dirty = apply(all);
      for (const id of previous) dirty.add(id);
      return dirty;
    },
    /** Record a write the service made itself, so its next look is not stale. */
    record(dayId: string, key: string, value: string | undefined, at: string): void {
      const id = entryIdOf(key);
      if (id === undefined) return;
      const bead = beads.get(dayId) ?? new Map<string, IndexedEntry>();
      if (value === undefined) bead.delete(id);
      else bead.set(id, toEntry(id, { id: dayId, updatedAt: at, metadata: {} }, key, value));
      beads.set(dayId, bead);
    },
    /** Every bead that holds this entry id; more than one is a duplicate. */
    find(id: string): IndexedEntry[] {
      const out: IndexedEntry[] = [];
      for (const entries of beads.values()) {
        const found = entries.get(id);
        if (found !== undefined) out.push(found);
      }
      return out;
    },
  };
};

export type BrainIndex = ReturnType<typeof createBrainIndex>;
