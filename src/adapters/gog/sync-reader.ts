// Incremental reads of a Google calendar: a full listing that ends in a sync token,
// then "what changed since that token", through gog's Discovery passthrough
// (`gog api call calendar v3 events.list`). gog still owns OAuth; this file only
// builds the request and validates the answer.
//
// Read only, held twice like the reader: this object has no write method, and every
// call carries `--readonly`, which makes gog refuse a mutating request at runtime.
//
// Google answers a stale or invalid token with HTTP 410 (reason fullSyncRequired).
// That is not an error to log and retry: it is SyncTokenExpired, and the caller
// does a full listing again.

import { z } from "zod";
import { BRAIN, ORIGIN } from "../../import/origin.js";
import type { ProviderEvent } from "../provider.js";
import { toProviderEvent } from "./provider.js";
import { execRunner, GogError, type GogRunner } from "./runner.js";

export interface EventPage {
  /** Every event in the answer, including cancelled ones (status "cancelled"). */
  readonly events: readonly ProviderEvent[];
  readonly nextSyncToken: string;
}

export interface IncrementalReader {
  /** Every event in the window, and the token to ask "what changed" from now on. */
  full(
    calendarId: string,
    window: { readonly from: string; readonly to: string },
  ): Promise<EventPage>;
  /** What changed since the token. Throws SyncTokenExpired when Google wants a full sync. */
  changes(calendarId: string, syncToken: string): Promise<EventPage>;
  /** Every event the live sync pushed from brain, at any date, deleted ones included. */
  brainOrigin(calendarId: string): Promise<readonly ProviderEvent[]>;
}

export class SyncTokenExpired extends Error {
  constructor(calendarId: string) {
    super(`sync token for ${calendarId} is no longer valid; a full sync is required`);
    this.name = "SyncTokenExpired";
  }
}

const pageSchema = z.object({
  items: z.array(z.unknown()).optional(),
  nextPageToken: z.string().optional(),
  nextSyncToken: z.string().optional(),
});

// Must be identical on the full listing and every incremental call that follows it.
const COMMON = { singleEvents: true, showDeleted: true, maxResults: 2500 } as const;
const MAX_PAGES = 50;
const EXPIRED = /fullSyncRequired|"code":\s*410/;

interface SyncReaderOptions {
  readonly account: string;
  readonly runner?: GogRunner;
  readonly bin?: string;
}

const safeId = (id: string): string => {
  if (id === "" || id.startsWith("-")) throw new Error(`refusing unsafe calendar id "${id}"`);
  return id;
};

export const createGogSyncReader = (options: SyncReaderOptions): IncrementalReader => {
  const run = options.runner ?? execRunner(options.bin ?? process.env.GOG_BIN ?? "gog");
  const call = async (params: Record<string, unknown>) => {
    const argv = ["api", "call", "calendar", "v3", "events.list", "-a", options.account];
    const flags = ["--readonly", "--json", "--no-input", "--params", JSON.stringify(params)];
    let stdout: string;
    try {
      ({ stdout } = await run([...argv, ...flags]));
    } catch (error) {
      const text = error instanceof GogError ? `${error.message}\n${error.stderr}` : String(error);
      if (EXPIRED.test(text)) throw new SyncTokenExpired(String(params.calendarId));
      throw error;
    }
    try {
      return pageSchema.parse(JSON.parse(stdout));
    } catch {
      throw new GogError("gog events.list: unexpected output", null, stdout.slice(0, 200));
    }
  };
  const pages = async (params: Record<string, unknown>) => {
    const events: ProviderEvent[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const answer = await call(pageToken === undefined ? params : { ...params, pageToken });
      events.push(...(answer.items ?? []).map(toProviderEvent));
      if (answer.nextPageToken === undefined) return { events, token: answer.nextSyncToken };
      pageToken = answer.nextPageToken;
    }
    throw new GogError(`gog events.list ${String(params.calendarId)}: too many pages`, null, "");
  };
  const listAll = async (params: Record<string, unknown>): Promise<EventPage> => {
    const { events, token } = await pages(params);
    if (token === undefined) {
      throw new GogError(`gog events.list ${String(params.calendarId)}: no sync token`, null, "");
    }
    return { events, nextSyncToken: token };
  };
  return {
    full: (calendarId, window) =>
      listAll({
        ...COMMON,
        calendarId: safeId(calendarId),
        timeMin: window.from,
        timeMax: window.to,
      }),
    changes: (calendarId, syncToken) =>
      listAll({ ...COMMON, calendarId: safeId(calendarId), syncToken }),
    brainOrigin: async (calendarId) => {
      const privateExtendedProperty = `${ORIGIN}=${BRAIN}`;
      const read = await pages({
        ...COMMON,
        calendarId: safeId(calendarId),
        privateExtendedProperty,
      });
      return read.events;
    },
  };
};
