// A calendar READER backed by gog: list events and read free/busy, nothing else.
//
// The Google-to-brain import must never write to a source calendar. That is held
// two ways. Structurally: this object has no create, update or delete, and it is
// not a CalendarProvider, so the import cannot be handed a write path. And inside
// gog: every call carries `--readonly`, which makes gog refuse a mutating request
// at runtime even if an argv were ever built wrong.

import { z } from "zod";
import type { ProviderEvent } from "../provider.js";
import { createGogProvider } from "./provider.js";
import { execRunner, GogError, type GogRunner } from "./runner.js";

export interface BusyBlock {
  /** RFC 3339 instants, as Google reports them (UTC). */
  readonly start: string;
  readonly end: string;
}

interface ReadWindow {
  /** RFC 3339 instants. */
  readonly from: string;
  readonly to: string;
}

export interface CalendarReader {
  listEvents(calendarId: string, window: ReadWindow): Promise<readonly ProviderEvent[]>;
  /** For a calendar shared free/busy only: busy blocks, no titles and no ids. */
  freeBusy(calendarId: string, window: ReadWindow): Promise<readonly BusyBlock[]>;
}

const busySchema = z.object({
  calendars: z.record(
    z.string(),
    z.object({
      busy: z.array(z.object({ start: z.string(), end: z.string() })).optional(),
      errors: z.array(z.object({ reason: z.string().optional() })).optional(),
    }),
  ),
});

interface GogReaderOptions {
  /** The Google account gog reads as. Required. */
  readonly account: string;
  readonly runner?: GogRunner;
  readonly bin?: string;
}

const safeId = (id: string): string => {
  if (id === "" || id.startsWith("-")) throw new Error(`refusing unsafe calendar id "${id}"`);
  return id;
};

export const createGogReader = (options: GogReaderOptions): CalendarReader => {
  const run = options.runner ?? execRunner(options.bin ?? process.env.GOG_BIN ?? "gog");
  const events = createGogProvider({ account: options.account, runner: run, readonly: true });
  return {
    listEvents: (calendarId, window) => events.listEvents(calendarId, window),
    async freeBusy(calendarId, window) {
      const { stdout } = await run([
        "calendar",
        "-a",
        options.account,
        "--json",
        "--no-input",
        "--readonly",
        "freebusy",
        `--from=${window.from}`,
        `--to=${window.to}`,
        safeId(calendarId),
      ]);
      let parsed: z.infer<typeof busySchema>;
      try {
        parsed = busySchema.parse(JSON.parse(stdout));
      } catch {
        throw new GogError("gog freebusy: unexpected output", null, stdout.slice(0, 200));
      }
      const entry = parsed.calendars[calendarId];
      if (entry === undefined || (entry.errors ?? []).length > 0) {
        const reason = entry?.errors?.[0]?.reason ?? "calendar missing from the response";
        throw new GogError(`gog freebusy ${calendarId}: ${reason}`, null, "");
      }
      return entry.busy ?? [];
    },
  };
};
