// A calendar entry authored in brain, and what it looks like on Google. Pure.
//
// A brain entry is one metadata key on a day bead:
//
//   key    cal.<entry id>          entry id: letters, digits and _, unique across days
//   value  {"title":"Dentist","start":"2026-12-05T15:00:00-08:00","end":"2026-12-05T16:00:00-08:00"}
//          optional "description" and "location"; an all-day entry uses dates and
//          "allDay": true, with an exclusive end date as Google has it
//
// The fingerprint is what "the same content" means on both sides: title, start,
// end, all-day, description and location, with times compared as instants so an
// offset Google rewrote does not count as an edit.

import { createHash } from "node:crypto";
import { z } from "zod";
import type { EventDraft, ProviderEvent } from "../adapters/provider.js";
import { BRAIN, ENTRY, HASH, ORIGIN } from "../import/origin.js";

const ENTRY_PREFIX = "cal.";
const ENTRY_ID = /^[A-Za-z0-9_]{1,64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface EntryFields {
  readonly title: string;
  readonly start: string;
  readonly end: string;
  readonly allDay: boolean;
  readonly description: string;
  readonly location: string;
}

const isInstant = (s: string): boolean => !DATE.test(s) && !Number.isNaN(Date.parse(s));

const entrySchema = z
  .object({
    title: z.string().min(1).max(1024),
    start: z.string().min(1),
    end: z.string().min(1),
    allDay: z.boolean().optional(),
    description: z.string().max(8192).optional(),
    location: z.string().max(1024).optional(),
  })
  .passthrough()
  .refine(
    (e) =>
      e.allDay === true
        ? DATE.test(e.start) && DATE.test(e.end) && e.end > e.start
        : isInstant(e.start) && isInstant(e.end) && Date.parse(e.end) > Date.parse(e.start),
    "start and end must both be RFC 3339 instants (or dates with allDay), with end after start",
  );

/** The entry id in a metadata key, or undefined when the key is not a brain entry. */
export const entryIdOf = (key: string): string | undefined => {
  if (!key.startsWith(ENTRY_PREFIX)) return undefined;
  const id = key.slice(ENTRY_PREFIX.length);
  return ENTRY_ID.test(id) ? id : undefined;
};

export type ParsedEntry =
  | { readonly ok: true; readonly fields: EntryFields; readonly raw: Record<string, unknown> }
  | { readonly ok: false; readonly error: string };

export const parseEntry = (value: string): ParsedEntry => {
  let json: unknown;
  try {
    json = JSON.parse(value);
  } catch {
    return { ok: false, error: "value is not JSON" };
  }
  const parsed = entrySchema.safeParse(json);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "invalid" };
  const e = parsed.data;
  const fields: EntryFields = {
    title: e.title,
    start: e.start,
    end: e.end,
    allDay: e.allDay === true,
    description: e.description ?? "",
    location: e.location ?? "",
  };
  return { ok: true, fields, raw: e as Record<string, unknown> };
};

/** The same fields, read off a Google event. */
export const fieldsOfEvent = (event: ProviderEvent): EntryFields => {
  const allDay = event.start?.dateTime === undefined && event.start?.date !== undefined;
  return {
    title: event.summary ?? "",
    start: event.start?.dateTime ?? event.start?.date ?? "",
    end: event.end?.dateTime ?? event.end?.date ?? "",
    allDay,
    description: event.description ?? "",
    location: event.location ?? "",
  };
};

const instant = (s: string, allDay: boolean): string =>
  allDay || Number.isNaN(Date.parse(s)) ? s : new Date(s).toISOString();

export const fingerprint = (f: EntryFields): string => {
  const canonical = JSON.stringify([
    f.title,
    instant(f.start, f.allDay),
    instant(f.end, f.allDay),
    f.allDay,
    f.description,
    f.location,
  ]);
  return createHash("sha256").update(canonical).digest("hex").slice(0, 24);
};

/** The Google event a brain entry becomes, tagged with its origin and agreed content. */
export const draftOf = (id: string, f: EntryFields, timeZone: string): EventDraft => ({
  summary: f.title,
  description: f.description,
  location: f.location,
  from: f.start,
  to: f.end,
  ...(f.allDay ? { allDay: true } : { timeZone }),
  privateProperties: { [ORIGIN]: BRAIN, [ENTRY]: id, [HASH]: fingerprint(f) },
});

/** The brain entry value after a Google-side edit: other keys the author kept survive. */
export const entryValue = (raw: Readonly<Record<string, unknown>>, f: EntryFields): string => {
  const { allDay: _a, description: _d, location: _l, ...rest } = raw;
  return JSON.stringify({
    ...rest,
    title: f.title,
    start: f.start,
    end: f.end,
    ...(f.allDay ? { allDay: true } : {}),
    ...(f.description === "" ? {} : { description: f.description }),
    ...(f.location === "" ? {} : { location: f.location }),
  });
};

/** The local day an entry starts on, in the sync's time zone. */
export const dayOfFields = (f: EntryFields, timeZone: string): string =>
  f.allDay
    ? f.start
    : new Intl.DateTimeFormat("en-CA", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date(f.start));
