// In-memory Google and brain for the live-sync tests. No gog, no brain store, no network.
//
// The fake Google keeps a change log per calendar, so a sync token is "how far into the
// log you have read", a UI edit keeps the event's private properties (as Google does),
// and a deletion is seen by an incremental read as a bare stub with no properties.

import type { EventPage, IncrementalReader } from "../adapters/gog/sync-reader.js";
import { SyncTokenExpired } from "../adapters/gog/sync-reader.js";
import type { CalendarProvider, EventDraft, ProviderEvent } from "../adapters/provider.js";
import type { DayBead, DayBeadFeed, DayStore } from "../import/day-store.js";
import { isBrainOrigin } from "../import/origin.js";
import type { PeriodStore } from "../import/provision.js";
import { assertPermitted } from "../sync/loop/policy.js";

export const makeClock = (start: number) => {
  let ms = start;
  return {
    now: (): Date => new Date(ms),
    tick(seconds: number): void {
      ms += seconds * 1000;
    },
  };
};
export type Clock = ReturnType<typeof makeClock>;

const timeOf = (value: string | undefined, allDay: boolean) =>
  value === undefined ? undefined : allDay ? { date: value } : { dateTime: value };

const drafted = (prior: ProviderEvent | undefined, id: string, d: EventDraft): ProviderEvent => ({
  ...(prior ?? {}),
  id,
  summary: d.summary ?? prior?.summary,
  description: d.description ?? prior?.description,
  location: d.location ?? prior?.location,
  start: timeOf(d.from, d.allDay === true) ?? prior?.start,
  end: timeOf(d.to, d.allDay === true) ?? prior?.end,
  privateProperties: { ...(prior?.privateProperties ?? {}), ...(d.privateProperties ?? {}) },
});

type NewEvent = Omit<ProviderEvent, "privateProperties"> & Partial<ProviderEvent>;

const instant = (t: ProviderEvent["start"]): number =>
  Date.parse(t?.dateTime ?? `${t?.date ?? ""}T00:00:00Z`);

/** Google's timeMin/timeMax: an event overlapping the window, or one with no times. */
const overlaps = (e: ProviderEvent, w: { from: string; to: string }): boolean =>
  e.start === undefined ||
  (instant(e.start) < Date.parse(w.to) && instant(e.end ?? e.start) > Date.parse(w.from));

export const fakeGoogle = (clock: Clock) => {
  const events = new Map<string, Map<string, ProviderEvent>>();
  const logs = new Map<string, { id: string; stub: boolean }[]>();
  const writes: string[] = [];
  const expired = new Set<string>();
  let n = 0;
  const stamp = () => ({ updated: clock.now().toISOString(), etag: `e${++n}` });
  const get = (cal: string, id: string) => events.get(cal)?.get(id);
  const record = (cal: string, event: ProviderEvent, stub = false): ProviderEvent => {
    const map = events.get(cal) ?? new Map<string, ProviderEvent>();
    map.set(event.id, event);
    events.set(cal, map);
    logs.set(cal, [...(logs.get(cal) ?? []), { id: event.id, stub }]);
    return event;
  };
  const changes = async (cal: string, token: string): Promise<EventPage> => {
    if (expired.has(cal)) throw new SyncTokenExpired(cal);
    const log = logs.get(cal) ?? [];
    const seen = new Map<string, ProviderEvent>();
    for (const { id, stub } of log.slice(Number(token))) {
      const e = get(cal, id) as ProviderEvent;
      seen.set(id, stub ? { id, status: "cancelled", etag: e.etag, privateProperties: {} } : e);
    }
    return { events: [...seen.values()], nextSyncToken: String(log.length) };
  };
  const reader: IncrementalReader = {
    full: async (cal, window) => ({
      events: [...(events.get(cal)?.values() ?? [])].filter((e) => overlaps(e, window)),
      nextSyncToken: String(logs.get(cal)?.length ?? 0),
    }),
    changes,
    brainOrigin: async (cal) => [...(events.get(cal)?.values() ?? [])].filter(isBrainOrigin),
  };
  const provider: CalendarProvider = {
    name: "fake",
    listEvents: async (cal) => live(cal),
    getEvent: async (cal, id) => get(cal, id) as ProviderEvent,
    createEvent: async (policy, cal, draft) => {
      assertPermitted(policy, cal, "INSERT");
      writes.push(`insert ${cal}`);
      return record(cal, { ...drafted(undefined, `g${++n}`, draft), ...stamp() });
    },
    updateEvent: async (policy, cal, id, draft) => {
      assertPermitted(policy, cal, "UPDATE");
      writes.push(`update ${cal} ${id}`);
      return record(cal, { ...drafted(get(cal, id), id, draft), ...stamp() });
    },
    deleteEvent: async () => {
      throw new Error("delete must never be called");
    },
  };
  const live = (cal: string) =>
    [...(events.get(cal)?.values() ?? [])].filter((e) => e.status !== "cancelled");
  const existing = (cal: string, id: string): ProviderEvent => {
    const prior = get(cal, id);
    if (prior === undefined) throw new Error(`no event ${id}`);
    return prior;
  };
  return {
    writes,
    expired,
    get,
    live,
    reader: () => reader,
    provider: () => provider,
    /** An event created by a person in Google Calendar. */
    put: (cal: string, event: NewEvent) =>
      record(cal, { privateProperties: {}, ...event, ...stamp() }),
    /** An edit made by a person in Google Calendar: private properties survive it. */
    edit: (cal: string, id: string, patch: Partial<ProviderEvent>) =>
      record(cal, { ...existing(cal, id), ...patch, ...stamp() }),
    cancel: (cal: string, id: string) =>
      record(cal, { ...existing(cal, id), status: "cancelled", ...stamp() }, true),
  };
};
export type FakeGoogle = ReturnType<typeof fakeGoogle>;

type Bead = { updatedAt: string; metadata: Record<string, string> };

export const fakeBrain = (clock: Clock) => {
  const beads = new Map<string, Bead>();
  const stamp = () => `${clock.now().toISOString().slice(0, 19)}Z`;
  const meta = (dayId: string): Record<string, string> => beads.get(dayId)?.metadata ?? {};
  const view = (id: string): DayBead => {
    const b = beads.get(id) as Bead;
    return { id, updatedAt: b.updatedAt, metadata: { ...b.metadata } };
  };
  const store: DayStore & DayBeadFeed = {
    read: async (dayId) => (beads.has(dayId) ? { ...meta(dayId) } : null),
    write: async (dayId, set, unset) => {
      const bead = beads.get(dayId);
      if (bead === undefined) throw new Error(`write to missing bead ${dayId}`);
      for (const k of unset) delete bead.metadata[k];
      Object.assign(bead.metadata, set);
      bead.updatedAt = stamp();
    },
    many: async (ids) => ids.filter((id) => beads.has(id)).map(view),
    updatedAfter: async (instant) =>
      [...beads.keys()]
        .filter((id) => instant === undefined || (beads.get(id)?.updatedAt ?? "") > instant)
        .map(view),
  };
  return {
    beads,
    store,
    meta,
    addDays(...days: string[]): void {
      for (const d of days) beads.set(`day-${d}`, { updatedAt: stamp(), metadata: {} });
    },
    /** A person (or agent) editing a day bead's metadata. */
    set(dayId: string, key: string, value: string | undefined): void {
      const bead = beads.get(dayId);
      if (bead === undefined) throw new Error(`no bead ${dayId}`);
      if (value === undefined) delete bead.metadata[key];
      else bead.metadata[key] = value;
      bead.updatedAt = stamp();
    },
  };
};
export type FakeBrain = ReturnType<typeof fakeBrain>;

export const fakePeriods = (brain: FakeBrain, existing: string[]) => {
  const have = new Set(existing);
  const created: string[] = [];
  const store: PeriodStore = {
    existing: async (_kind, ids) =>
      new Set(ids.filter((id) => have.has(id) || brain.beads.has(id))),
    create: async (bead) => {
      created.push(bead.id);
      have.add(bead.id);
      if (bead.kind === "day") brain.addDays(bead.date);
    },
  };
  return { store, created };
};
