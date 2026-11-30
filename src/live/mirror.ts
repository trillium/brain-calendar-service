// The Google side of brain-authored entries: every event on the two-way calendar that
// the service pushed from a brain entry, by entry id, kept current from the same
// incremental reads that feed the import.
//
// The binding between a brain entry and its Google event lives on the event itself
// (bcs-entry, origin.ts), so this mirror can always be rebuilt from one full read of
// the calendar; it needs no table of its own. A deleted event arrives from an
// incremental read as a bare stub (id and status), so the mirror keeps what it last
// knew about each event to recognize the stub.

import type { ProviderEvent } from "../adapters/provider.js";
import { ENTRY, isBrainOrigin } from "../import/origin.js";

const isLive = (e: ProviderEvent | undefined): boolean =>
  e !== undefined && e.status !== "cancelled";

const sameVersion = (a: ProviderEvent, b: ProviderEvent): boolean =>
  a.etag !== undefined && a.etag === b.etag && a.status === b.status;

/** Whether an incoming event should become the one an entry is bound to. */
const replaces = (event: ProviderEvent, known: ProviderEvent | undefined): boolean => {
  if (known === undefined) return true;
  // A second, cancelled copy must not hide the live event the entry is bound to.
  if (known.id !== event.id && isLive(known) && !isLive(event)) return false;
  return !sameVersion(known, event);
};

/** A deleted-event stub carries no properties: keep the last known ones. */
const merged = (incoming: ProviderEvent, known: ProviderEvent | undefined): ProviderEvent => {
  if (isBrainOrigin(incoming) || known === undefined || known.id !== incoming.id) return incoming;
  return { ...known, ...incoming, privateProperties: known.privateProperties };
};

export const createBrainOriginMirror = () => {
  const byEntry = new Map<string, ProviderEvent>();
  const entryOfEvent = new Map<string, string>();
  const released = new Set<string>();
  let ready = false;

  /** Fold in events from a read; return the entry ids whose event changed. */
  const apply = (events: readonly ProviderEvent[]): Set<string> => {
    const dirty = new Set<string>();
    for (const incoming of events) {
      const entry = isBrainOrigin(incoming)
        ? (incoming.privateProperties[ENTRY] as string)
        : entryOfEvent.get(incoming.id);
      if (entry === undefined || (released.has(incoming.id) && !isLive(incoming))) continue;
      const known = byEntry.get(entry);
      const event = merged(incoming, known);
      entryOfEvent.set(event.id, entry);
      if (!replaces(event, known)) continue;
      byEntry.set(entry, event);
      dirty.add(entry);
    }
    return dirty;
  };

  return {
    apply,
    /** True once a full read of the calendar has been applied. */
    isReady: (): boolean => ready,
    /** Does this event belong here (rather than to the import)? */
    owns: (event: ProviderEvent): boolean => isBrainOrigin(event) || entryOfEvent.has(event.id),
    /** Replace everything with a full read of the calendar. */
    reset(events: readonly ProviderEvent[]): Set<string> {
      const dirty = new Set(byEntry.keys());
      byEntry.clear();
      entryOfEvent.clear();
      for (const id of apply(events)) dirty.add(id);
      ready = true;
      return dirty;
    },
    /** The entry's deletion was applied to brain: a later entry with this id is new. */
    release(entry: string): void {
      const event = byEntry.get(entry);
      if (event === undefined || isLive(event)) return;
      released.add(event.id);
      byEntry.delete(entry);
    },
    get: (entry: string): ProviderEvent | undefined => byEntry.get(entry),
    entries: (): Set<string> => new Set(byEntry.keys()),
  };
};

export type BrainOriginMirror = ReturnType<typeof createBrainOriginMirror>;
