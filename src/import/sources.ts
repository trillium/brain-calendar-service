// Which Google calendars the Google-to-brain import reads, and how.
//
// The list is a host-local JSON file the owner edits (it names their accounts and
// calendars, so it does not live in this public repository). Every entry is read
// only. `mode: "events"` imports each event with its title; `mode: "freebusy"` is
// for a calendar shared free/busy only, which has no titles and no event ids, so
// each busy block is imported as an untitled busy entry.

import { readFileSync } from "node:fs";
import { z } from "zod";

// The alias becomes part of a bead metadata key, so it is held to that key alphabet.
const ALIAS = /^[a-z][a-z0-9_]{0,31}$/;
// Google's generated holiday calendars, which the owner asked to skip.
const HOLIDAY_CALENDAR = /#holiday@group\.v\.calendar\.google\.com$/;

const SourceSchema = z
  .object({
    alias: z.string().regex(ALIAS, "alias must be lowercase letters, digits and _"),
    account: z.string().includes("@"),
    calendarId: z
      .string()
      .min(1)
      .refine((id) => !HOLIDAY_CALENDAR.test(id), "holiday calendars are not imported"),
    mode: z.enum(["events", "freebusy"]),
    /**
     * The two-way calendar: entries authored in brain are pushed to it by the live
     * sync (src/live). Writing still needs the calendar on the write allowlist.
     */
    push: z.boolean().optional(),
  })
  .strict();

const SourcesSchema = z
  .object({
    timeZone: z.string().min(1),
    /** The window is today through today + daysAhead, in timeZone, inclusive. */
    daysAhead: z.number().int().min(0).max(366),
    sources: z.array(SourceSchema).min(1),
  })
  .strict()
  .refine(
    (file) => new Set(file.sources.map((s) => s.alias)).size === file.sources.length,
    "every source needs its own alias",
  )
  .refine(
    (file) => file.sources.filter((s) => s.push === true).length <= 1,
    "at most one source can be the push (two-way) calendar",
  )
  .refine(
    (file) => file.sources.every((s) => s.push !== true || s.mode === "events"),
    "the push calendar must be read in events mode",
  );

export type ImportSource = z.infer<typeof SourceSchema>;
export type ImportConfig = z.infer<typeof SourcesSchema>;

export class SourcesError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SourcesError";
  }
}

export const parseSources = (raw: unknown): ImportConfig => {
  const parsed = SourcesSchema.safeParse(raw);
  if (!parsed.success) throw new SourcesError(`import sources: ${parsed.error.message}`);
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: parsed.data.timeZone });
  } catch {
    throw new SourcesError(`import sources: unknown timeZone ${parsed.data.timeZone}`);
  }
  return parsed.data;
};

export const loadSources = (path: string): ImportConfig => {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new SourcesError(`cannot read import sources ${path}: ${String(error)}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SourcesError(`import sources ${path} is not JSON`);
  }
  return parseSources(raw);
};
