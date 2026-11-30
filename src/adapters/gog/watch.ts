// Google Calendar push-notification channels, through gog's Discovery passthrough.
//
// `events.watch` asks Google to POST to a public HTTPS address whenever a calendar
// changes; `channels.stop` ends a channel. Neither touches an event: they are POSTs
// only because that is how the API spells "subscribe", which is why they need
// gog's --allow-write and cannot carry --readonly. They are the only non-read
// requests this service makes to a source calendar, and they are built here and
// nowhere else.
//
// The channel token is a secret Google echoes back in X-Goog-Channel-Token, so a
// notification can be told apart from a forged one. It is passed in the request
// body on gog's argv, never logged, and kept in the 0600 service state file.

import { z } from "zod";
import { execRunner, GogError, type GogRunner } from "./runner.js";

interface WatchChannel {
  readonly id: string;
  readonly resourceId: string;
  readonly token: string;
  readonly calendarId: string;
  /** Unix milliseconds. */
  readonly expiration: number;
}

export interface ChannelClient {
  watch(
    calendarId: string,
    channel: { readonly id: string; readonly token: string; readonly expiration: number },
    address: string,
  ): Promise<WatchChannel>;
  stop(channel: Pick<WatchChannel, "id" | "resourceId">): Promise<void>;
}

const watchAnswer = z.object({
  id: z.string().min(1),
  resourceId: z.string().min(1),
  expiration: z.union([z.string(), z.number()]).optional(),
});

interface ChannelClientOptions {
  readonly account: string;
  readonly runner?: GogRunner;
  readonly bin?: string;
}

export const createGogChannelClient = (options: ChannelClientOptions): ChannelClient => {
  const run = options.runner ?? execRunner(options.bin ?? process.env.GOG_BIN ?? "gog");
  const call = (method: string, params: object, body: object) =>
    run([
      ...["api", "call", "calendar", "v3", method, "-a", options.account],
      ...["--json", "--no-input", "--allow-write", "--force"],
      ...["--params", JSON.stringify(params), "--body", JSON.stringify(body)],
    ]);
  return {
    async watch(calendarId, channel, address) {
      if (!address.startsWith("https://")) throw new Error("a push address must be https");
      const body = {
        ...channel,
        expiration: String(channel.expiration),
        type: "web_hook",
        address,
      };
      const { stdout } = await call("events.watch", { calendarId }, body);
      let parsed: z.infer<typeof watchAnswer>;
      try {
        parsed = watchAnswer.parse(JSON.parse(stdout));
      } catch {
        throw new GogError("gog events.watch: unexpected output", null, stdout.slice(0, 200));
      }
      const expiration = Number(parsed.expiration ?? channel.expiration);
      return {
        id: parsed.id,
        resourceId: parsed.resourceId,
        token: channel.token,
        calendarId,
        expiration,
      };
    },
    async stop(channel) {
      await call("channels.stop", {}, { id: channel.id, resourceId: channel.resourceId });
    },
  };
};
