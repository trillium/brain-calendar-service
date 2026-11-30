// The write allowlist: which provider calendars a live round may write to.
//
// Registering a calendar (calendar:register) lets the service READ it and keep a
// cursor for it. It does not let the service write to it. Writing needs the
// calendar's remote id in this allowlist, which is a host-local file the owner
// edits, kept outside the repository so a checkout cannot grant itself access.
//
// Deletes are off, and not as a flag that can be flipped: the schema only accepts
// `"deletes": false`, and the policy built here never contains a DELETE pair.
// A calendar not in the list gets an EMPTY SyncPolicy, so every write to it is
// refused by the transport with a PolicyViolation before gog is asked.

import { readFileSync } from "node:fs";
import { z } from "zod";
import { allow, type SyncPolicy } from "./policy.js";

const AllowlistSchema = z
  .object({
    provider: z.string().min(1),
    calendars: z.array(z.string().min(1)),
    deletes: z.literal(false),
  })
  .strict();

export type WriteAllowlist = z.infer<typeof AllowlistSchema>;

/** The allowlist a host with no allowlist file has: nothing is writable. */
export const DENY_ALL: WriteAllowlist = { provider: "google", calendars: [], deletes: false };

export class AllowlistError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AllowlistError";
  }
}

export const parseAllowlist = (raw: unknown): WriteAllowlist => {
  const parsed = AllowlistSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AllowlistError(`write allowlist is malformed: ${parsed.error.message}`);
  }
  return parsed.data;
};

/** Read the allowlist file. No path means no file: deny all. */
export const loadAllowlist = (path: string | undefined): WriteAllowlist => {
  if (path === undefined || path === "") return DENY_ALL;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new AllowlistError(`cannot read write allowlist ${path}: ${String(error)}`);
  }
  try {
    return parseAllowlist(JSON.parse(text));
  } catch (error) {
    if (error instanceof AllowlistError) throw error;
    throw new AllowlistError(`write allowlist ${path} is not JSON`);
  }
};

export const isWritable = (
  list: WriteAllowlist,
  provider: string,
  remoteCalendarId: string,
): boolean => list.provider === provider && list.calendars.includes(remoteCalendarId);

/**
 * The policy a live round runs under: INSERT and UPDATE on the one calendar when
 * it is allowlisted, otherwise nothing at all.
 */
export const writePolicy = (
  list: WriteAllowlist,
  provider: string,
  remoteCalendarId: string,
): SyncPolicy =>
  isWritable(list, provider, remoteCalendarId)
    ? allow(provider, [
        [remoteCalendarId, "INSERT"],
        [remoteCalendarId, "UPDATE"],
      ])
    : allow(provider, []);
