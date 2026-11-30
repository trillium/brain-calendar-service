// Brain-authored entries and the two-way calendar: settle each entry that changed
// on either side, by the rule in decide.ts.
//
// Every Google write goes through CalendarProvider.createEvent/updateEvent with the
// SyncPolicy built from the write allowlist, so a calendar that is not allowlisted is
// refused by the transport before gog is asked, and there is no delete here at all:
// the policy holds no DELETE and nothing in this file calls deleteEvent.

import type { CalendarProvider, ProviderEvent } from "../adapters/provider.js";
import type { DayStore } from "../import/day-store.js";
import { dayIdOf } from "../import/entries.js";
import { BRAIN, ENTRY, HASH, ORIGIN } from "../import/origin.js";
import type { SyncPolicy } from "../sync/loop/policy.js";
import type { BrainIndex, IndexedEntry } from "./brain-index.js";
import { type Action, type BrainSide, decide, type GoogleSide } from "./decide.js";
import {
  dayOfFields,
  draftOf,
  type EntryFields,
  entryValue,
  fieldsOfEvent,
  fingerprint,
} from "./entry.js";
import type { BrainOriginMirror } from "./mirror.js";

export interface PushTarget {
  readonly provider: CalendarProvider;
  readonly policy: SyncPolicy;
  readonly calendarId: string;
  readonly timeZone: string;
  readonly store: DayStore;
  readonly ensureDays: (days: readonly string[]) => Promise<void>;
  readonly index: BrainIndex;
  readonly mirror: BrainOriginMirror;
  /** The days the last full read of the calendar covered: only these may get a create. */
  readonly windowDays: ReadonlySet<string>;
  readonly now: () => Date;
}

export interface Settled {
  readonly id: string;
  readonly action: Action | "invalid" | "duplicate";
  readonly detail?: string;
}

const googleSide = (event: ProviderEvent | undefined): GoogleSide | undefined =>
  event === undefined
    ? undefined
    : {
        cancelled: event.status === "cancelled",
        fields: fieldsOfEvent(event),
        agreed: event.privateProperties[HASH],
        updated: event.updated ?? "1970-01-01T00:00:00Z",
      };

const create = async (t: PushTarget, id: string, f: EntryFields) =>
  t.mirror.apply([
    await t.provider.createEvent(t.policy, t.calendarId, draftOf(id, f, t.timeZone)),
  ]);

const push = async (t: PushTarget, id: string, f: EntryFields, event: ProviderEvent) =>
  t.mirror.apply([
    await t.provider.updateEvent(t.policy, t.calendarId, event.id, draftOf(id, f, t.timeZone)),
  ]);

/** Google changed it: rewrite the brain entry (moving it to its new day), then agree. */
const pull = async (
  t: PushTarget,
  entry: IndexedEntry,
  raw: Record<string, unknown>,
  event: ProviderEvent,
) => {
  const fields = fieldsOfEvent(event);
  const target = dayIdOf(dayOfFields(fields, t.timeZone));
  const value = entryValue(raw, fields);
  const at = t.now().toISOString();
  if (target !== entry.dayId) await t.ensureDays([target.slice(4)]);
  await t.store.write(target, { [entry.key]: value }, []);
  t.index.record(target, entry.key, value, at);
  if (target !== entry.dayId) {
    await t.store.write(entry.dayId, {}, [entry.key]);
    t.index.record(entry.dayId, entry.key, undefined, at);
  }
  const agreed = { [ORIGIN]: BRAIN, [ENTRY]: entry.id, [HASH]: fingerprint(fields) };
  t.mirror.apply([
    await t.provider.updateEvent(t.policy, t.calendarId, event.id, { privateProperties: agreed }),
  ]);
};

const remove = async (t: PushTarget, entry: IndexedEntry) => {
  await t.store.write(entry.dayId, {}, [entry.key]);
  t.index.record(entry.dayId, entry.key, undefined, t.now().toISOString());
};

const act = async (
  t: PushTarget,
  action: Action,
  entry: IndexedEntry | undefined,
  event: ProviderEvent | undefined,
): Promise<void> => {
  if (entry === undefined || !entry.parsed.ok) return;
  const { fields, raw } = entry.parsed;
  if (action === "create") await create(t, entry.id, fields);
  if (action === "push" && event !== undefined) await push(t, entry.id, fields, event);
  if (action === "pull" && event !== undefined) await pull(t, entry, raw, event);
  if (action === "remove") await remove(t, entry);
};

/** Settle one entry id. Throws on a failed write; the caller reports and retries. */
export const settle = async (t: PushTarget, id: string): Promise<Settled> => {
  const found = t.index.find(id);
  if (found.length > 1) {
    return { id, action: "duplicate", detail: found.map((e) => e.dayId).join(",") };
  }
  const entry = found[0];
  if (entry !== undefined && !entry.parsed.ok) {
    return { id, action: "invalid", detail: `${entry.dayId}: ${entry.parsed.error}` };
  }
  const event = t.mirror.get(id);
  const brain: BrainSide | undefined =
    entry?.parsed.ok === true
      ? { fields: entry.parsed.fields, changedAt: entry.changedAt }
      : undefined;
  const action = decide(brain, googleSide(event));
  const outside = brain !== undefined && !t.windowDays.has(dayOfFields(brain.fields, t.timeZone));
  if (action === "create" && outside) {
    return { id, action: "none", detail: "outside window" };
  }
  await act(t, action, entry, event);
  return { id, action, ...(event === undefined ? {} : { detail: event.id }) };
};
