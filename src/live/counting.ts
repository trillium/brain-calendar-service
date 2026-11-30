// Write counters for the live sync, kept by wrapping the ports rather than by every
// caller remembering to count. They are how "no echo loop" is shown: after a round
// trip settles, every counter stays flat while nothing changes on either side.

import type { IncrementalReader } from "../adapters/gog/sync-reader.js";
import type { CalendarProvider } from "../adapters/provider.js";
import type { DayStore } from "../import/day-store.js";
import type { PeriodStore } from "../import/provision.js";

export interface Counters {
  googleReads: number;
  googleInserts: number;
  googleUpdates: number;
  brainWrites: number;
  beadsCreated: number;
  errors: number;
}

export const zeroCounters = (): Counters => ({
  googleReads: 0,
  googleInserts: 0,
  googleUpdates: 0,
  brainWrites: 0,
  beadsCreated: 0,
  errors: 0,
});

export const countingReader = (inner: IncrementalReader, c: Counters): IncrementalReader => ({
  full: (id, window) => {
    c.googleReads += 1;
    return inner.full(id, window);
  },
  changes: (id, token) => {
    c.googleReads += 1;
    return inner.changes(id, token);
  },
  brainOrigin: (id) => {
    c.googleReads += 1;
    return inner.brainOrigin(id);
  },
});

/** The provider the live sync writes through: counted, and with no delete. */
export const countingProvider = (inner: CalendarProvider, c: Counters): CalendarProvider => ({
  name: inner.name,
  listEvents: (id, window) => inner.listEvents(id, window),
  getEvent: (id, eventId) => inner.getEvent(id, eventId),
  createEvent: async (policy, id, draft) => {
    const event = await inner.createEvent(policy, id, draft);
    c.googleInserts += 1;
    return event;
  },
  updateEvent: async (policy, id, eventId, draft) => {
    const event = await inner.updateEvent(policy, id, eventId, draft);
    c.googleUpdates += 1;
    return event;
  },
  deleteEvent: async () => {
    throw new Error("the live sync never deletes on Google: deletes are off");
  },
});

export const countingStore = (inner: DayStore, c: Counters): DayStore => ({
  read: (dayId) => inner.read(dayId),
  write: async (dayId, set, unset) => {
    await inner.write(dayId, set, unset);
    c.brainWrites += 1;
  },
});

export const countingPeriods = (inner: PeriodStore, c: Counters): PeriodStore => ({
  existing: (kind, ids) => inner.existing(kind, ids),
  create: async (bead) => {
    await inner.create(bead);
    c.beadsCreated += 1;
  },
});
