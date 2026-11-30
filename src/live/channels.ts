// Push channels: one Google `events.watch` channel per watchable source calendar,
// renewed before it expires, and the check that decides whether a request to the
// callback really is one of Google's notifications for one of them.
//
// A notification is accepted only when its X-Goog-Channel-ID names a channel this
// service opened, its X-Goog-Channel-Token equals that channel's secret (compared in
// constant time), and its X-Goog-Resource-ID is the resource Google said the channel
// watches. Google's first "sync" message can arrive before the watch call returns
// the resource id, so it is accepted on id and token alone, and it starts nothing.

import { randomBytes, timingSafeEqual } from "node:crypto";
import type { ChannelClient } from "../adapters/gog/watch.js";
import type { ImportSource } from "../import/sources.js";
import type { LiveState, StoredChannel } from "./state.js";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Ask for a week; Google may grant less, and the granted expiry is what is kept. */
const TTL_MS = 7 * DAY_MS;
/** Renew when less than this is left. */
const RENEW_BEFORE_MS = DAY_MS;

export interface Notification {
  readonly channelId: string | undefined;
  readonly token: string | undefined;
  readonly resourceId: string | undefined;
  readonly state: string | undefined;
}

export type Verdict =
  | { readonly ok: false }
  | { readonly ok: true; readonly alias: string; readonly sync: boolean };

const sameSecret = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export const verifyNotification = (
  channels: readonly StoredChannel[],
  n: Notification,
): Verdict => {
  const channel = channels.find((c) => c.id === n.channelId);
  if (channel === undefined || n.token === undefined || !sameSecret(channel.token, n.token)) {
    return { ok: false };
  }
  const sync = n.state === "sync";
  if (!sync && (channel.resourceId === "" || channel.resourceId !== n.resourceId))
    return { ok: false };
  return { ok: true, alias: channel.alias, sync };
};

export interface ChannelDeps {
  readonly clientFor: (account: string) => ChannelClient;
  readonly address: string;
  readonly state: LiveState;
  readonly save: () => void;
  readonly now: () => number;
  readonly log: (line: string) => void;
}

const open = async (deps: ChannelDeps, source: ImportSource): Promise<void> => {
  const pending: StoredChannel = {
    alias: source.alias,
    calendarId: source.calendarId,
    id: `bcs-${source.alias.replace(/_/g, "-")}-${randomBytes(6).toString("hex")}`,
    token: randomBytes(32).toString("hex"),
    resourceId: "",
    expiration: deps.now() + TTL_MS,
  };
  // Stored before the call, so the sync message Google may send first is recognized.
  deps.state.channels.push(pending);
  try {
    const opened = await deps
      .clientFor(source.account)
      .watch(source.calendarId, pending, deps.address);
    Object.assign(pending, { resourceId: opened.resourceId, expiration: opened.expiration });
  } finally {
    if (pending.resourceId === "")
      deps.state.channels.splice(deps.state.channels.indexOf(pending), 1);
    deps.save();
  }
  deps.log(
    `channel opened ${pending.id} for ${source.alias} until ${new Date(pending.expiration).toISOString()}`,
  );
};

const close = async (
  deps: ChannelDeps,
  source: ImportSource,
  old: StoredChannel,
): Promise<void> => {
  try {
    await deps.clientFor(source.account).stop(old);
  } catch (error) {
    deps.log(`channel stop ${old.id} failed (it expires by itself): ${String(error)}`);
  }
  deps.state.channels.splice(deps.state.channels.indexOf(old), 1);
  deps.save();
};

/** Open a channel for every watchable source that has none, or whose one is expiring. */
export const renewChannels = async (deps: ChannelDeps, sources: readonly ImportSource[]) => {
  for (const source of sources.filter((s) => s.mode === "events")) {
    const current = deps.state.channels.filter((c) => c.alias === source.alias);
    const fresh = current.some((c) => c.expiration - deps.now() > RENEW_BEFORE_MS);
    if (!fresh) await open(deps, source);
    for (const old of current)
      if (old.expiration - deps.now() <= RENEW_BEFORE_MS) await close(deps, source, old);
  }
};

/** The soonest a channel needs renewing, for the service's timer. */
export const nextRenewal = (state: LiveState): number =>
  Math.min(...state.channels.map((c) => c.expiration - RENEW_BEFORE_MS), Number.POSITIVE_INFINITY);
