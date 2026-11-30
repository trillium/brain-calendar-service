// The live sync's state on disk: a sync token per source calendar and the push
// channels it holds open with Google. One JSON file, mode 0600 (a channel token is
// what authenticates Google's notifications), replaced atomically on every save.
//
// Losing it costs nothing permanent: every start re-reads each calendar in full,
// which takes fresh tokens, and channels are re-created.

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

const channelSchema = z.object({
  alias: z.string(),
  calendarId: z.string(),
  id: z.string(),
  token: z.string(),
  /** Empty until Google answers the watch request. */
  resourceId: z.string(),
  expiration: z.number(),
});

const stateSchema = z.object({
  version: z.literal(1),
  syncTokens: z.record(z.string(), z.string()),
  channels: z.array(channelSchema),
});

export type StoredChannel = z.infer<typeof channelSchema>;
export type LiveState = z.infer<typeof stateSchema>;

const emptyState = (): LiveState => ({ version: 1, syncTokens: {}, channels: [] });

/** Read the state file; a missing or unreadable one starts empty (and says why). */
export const loadState = (path: string, warn: (line: string) => void): LiveState => {
  if (!existsSync(path)) return emptyState();
  try {
    return stateSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    warn(`state ${path} is unreadable, starting empty: ${String(error)}`);
    return emptyState();
  }
};

export const saveState = (path: string, state: LiveState): void => {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
};
