// The live two-way sync's moving parts, one step at a time. The service (service.ts)
// decides WHEN each step runs; this decides WHAT it does. Steps never overlap, so
// brain and Google are only ever written by one step at a time.
//
//   reconcile   the safety net: provision the window's day beads, re-read every
//               source in full (the existing import, which also takes a fresh sync
//               token per calendar), rebuild both sides' indexes, settle every entry
//   pullSource  one calendar's changes since its sync token (a 410 means a full read
//               of that calendar instead), onto the day beads
//   pollBrain   the day beads brain changed since the last look
//   settleDirty push or pull each brain-authored entry that changed on either side

import type { CalendarReader } from "../adapters/gog/reader.js";
import {
  type EventPage,
  type IncrementalReader,
  SyncTokenExpired,
} from "../adapters/gog/sync-reader.js";
import type { DayBeadFeed, DayStore } from "../import/day-store.js";
import { type ImportWindow, importWindow } from "../import/entries.js";
import { type PeriodStore, provisionDays } from "../import/provision.js";
import { type ImportReport, runImport } from "../import/run.js";
import type { ImportConfig, ImportSource } from "../import/sources.js";
import { createBrainIndex } from "./brain-index.js";
import { createBrainOriginMirror } from "./mirror.js";
import { pullOntoDays } from "./pull.js";
import { type PushTarget, type Settled, settle } from "./push.js";

interface EngineDeps {
  readonly config: ImportConfig;
  readonly syncReaderFor: (account: string) => IncrementalReader;
  /** For free/busy sources, which have no sync token. */
  readonly readerFor: (account: string) => CalendarReader;
  readonly feed: DayBeadFeed;
  readonly store: DayStore;
  readonly periods: PeriodStore;
  /** Absent when no source is the push calendar: then the sync is Google-to-brain only. */
  readonly push?: Pick<PushTarget, "provider" | "policy">;
  readonly now: () => Date;
  readonly tokens: Map<string, string>;
}

/** A bead's updated_at can be stamped before its write is visible: look back this far. */
const BRAIN_OVERLAP_MS = 5_000;

const sourceKey = (account: string, calendarId: string) => `${account}\n${calendarId}`;

/** Changes since the token, or a full read when Google says the token expired. */
const readSource = async (
  reader: IncrementalReader,
  source: ImportSource,
  token: string,
  window: ImportWindow,
) => {
  try {
    return { page: await reader.changes(source.calendarId, token), scope: "changed" as const };
  } catch (error) {
    if (!(error instanceof SyncTokenExpired)) throw error;
    return { page: await reader.full(source.calendarId, window), scope: "all" as const };
  }
};

export const createLiveEngine = (deps: EngineDeps) => {
  const index = createBrainIndex();
  const mirror = createBrainOriginMirror();
  const dirty = new Set<string>();
  let checkpoint: string | undefined;
  const { config } = deps;
  const pushSource = config.sources.find((s) => s.push === true);
  const window = () => importWindow(deps.now(), config.timeZone, config.daysAhead);
  const ensureDays = async (days: readonly string[]) => {
    await provisionDays(deps.periods, days);
  };
  const markDirty = (ids: Iterable<string>) => {
    for (const id of ids) dirty.add(id);
  };
  const advance = (stamps: readonly string[]) => {
    for (const s of stamps) if (checkpoint === undefined || s > checkpoint) checkpoint = s;
  };
  /** Rebuild the mirror from every brain-origin event, at any date; after a token is taken. */
  const resetMirror = async (source: ImportSource): Promise<Set<string>> =>
    mirror.reset(await deps.syncReaderFor(source.account).brainOrigin(source.calendarId));

  /** The full import, reading events by sync token so each read leaves a fresh token. */
  const importAll = async (): Promise<ImportReport> => {
    const reads = new Map<string, EventPage>();
    const readerFor = (account: string): CalendarReader => ({
      listEvents: async (calendarId, range) => {
        const page = await deps.syncReaderFor(account).full(calendarId, range);
        reads.set(sourceKey(account, calendarId), page);
        return page.events;
      },
      freeBusy: (calendarId, range) => deps.readerFor(account).freeBusy(calendarId, range),
    });
    const report = await runImport({
      config,
      readerFor,
      dayStore: deps.store,
      now: deps.now(),
      dryRun: false,
    });
    for (const source of config.sources) {
      const read = reads.get(sourceKey(source.account, source.calendarId));
      const ok = report.sources.find((s) => s.alias === source.alias)?.state === "read";
      if (read === undefined || !ok) continue;
      deps.tokens.set(source.alias, read.nextSyncToken);
      if (source.push === true) await resetMirror(source);
    }
    return report;
  };

  const reconcile = async (): Promise<ImportReport> => {
    await ensureDays(window().days);
    const beads = await deps.feed.updatedAfter(undefined);
    const report = await importAll();
    advance(beads.map((b) => b.updatedAt));
    index.reset(beads);
    markDirty([...index.ids(), ...mirror.entries()]);
    return report;
  };

  /** One calendar's changes since its token; returns the day beads written. */
  const pullSource = async (alias: string): Promise<number> => {
    const source = config.sources.find((s) => s.alias === alias);
    const token = deps.tokens.get(alias);
    if (source === undefined || source.mode !== "events" || token === undefined) return 0;
    const span = window();
    const reader = deps.syncReaderFor(source.account);
    const { page, scope } = await readSource(reader, source, token, span);
    if (source.push === true) {
      const mine = page.events.filter((e) => mirror.owns(e));
      markDirty(scope === "all" ? await resetMirror(source) : mirror.apply(mine));
    }
    // Brain-origin events go through too: the import never writes them (entries.ts),
    // and a stray `gcal.*` copy of one is removed.
    const target = { feed: deps.feed, store: deps.store, ensureDays };
    const written = await pullOntoDays(target, alias, page.events, span, config.timeZone, scope);
    deps.tokens.set(alias, page.nextSyncToken);
    return written;
  };

  /** The day beads changed since the last look; returns how many entries changed. */
  const pollBrain = async (): Promise<number> => {
    if (checkpoint === undefined) return 0;
    const since = new Date(Date.parse(checkpoint) - BRAIN_OVERLAP_MS).toISOString();
    const beads = await deps.feed.updatedAfter(since);
    advance(beads.map((b) => b.updatedAt));
    const changed = index.apply(beads);
    markDirty(changed);
    return changed.size;
  };

  const settleAll = async (target: PushTarget, ids: readonly string[]) => {
    const settled: Settled[] = [];
    const failed = new Map<string, unknown>();
    for (const id of ids) {
      try {
        settled.push(await settle(target, id));
      } catch (error) {
        failed.set(id, error);
      }
    }
    return { settled, failed };
  };

  /** Settle every entry that changed. Ids whose write failed are returned to retry. */
  const settleDirty = async () => {
    if (deps.push === undefined || pushSource === undefined || !mirror.isReady()) {
      return { settled: [] as Settled[], failed: new Map<string, unknown>() };
    }
    const ids = [...dirty];
    dirty.clear();
    // A create is only safe against a fresh read: a create whose answer was lost
    // shows up there (tagged with its entry id) instead of being made twice.
    if (ids.some((id) => mirror.get(id) === undefined)) {
      await pullSource(pushSource.alias).catch((error: unknown) => {
        markDirty(ids);
        throw error;
      });
    }
    const target: PushTarget = {
      ...deps.push,
      calendarId: pushSource.calendarId,
      timeZone: config.timeZone,
      store: deps.store,
      ensureDays,
      index,
      mirror,
      now: deps.now,
    };
    return settleAll(target, ids);
  };

  return { reconcile, pullSource, pollBrain, settleDirty, markDirty };
};

export type LiveEngine = ReturnType<typeof createLiveEngine>;
