// The push-notification receiver: the one inbound door of the live sync.
//
// It accepts exactly one thing: a POST to its path carrying the headers of a Google
// Calendar notification for a channel this service opened (channels.ts). Everything
// else gets a bare 404 and causes no work. A body is never read past 1 KB (Google
// sends none) and never used. Nothing from a request reaches a command line, brain or
// Google: an accepted notification only names a calendar alias to read again.

import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Notification, Verdict } from "./channels.js";

const MAX_BODY = 1024;

interface WebhookOptions {
  readonly host: string;
  readonly port: number;
  readonly path: string;
  readonly verify: (n: Notification) => Verdict;
  /** A verified change notification for this source calendar. */
  readonly onChange: (alias: string) => void;
}

const header = (req: IncomingMessage, name: string): string | undefined => {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
};

const notificationOf = (req: IncomingMessage): Notification => ({
  channelId: header(req, "x-goog-channel-id"),
  token: header(req, "x-goog-channel-token"),
  resourceId: header(req, "x-goog-resource-id"),
  state: header(req, "x-goog-resource-state"),
});

const pathOf = (req: IncomingMessage): string => (req.url ?? "").split("?")[0] ?? "";

export const startWebhook = (options: WebhookOptions): Promise<Server> => {
  const server = createServer((req, res) => {
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) req.destroy();
    });
    const verdict =
      req.method === "POST" && pathOf(req) === options.path
        ? options.verify(notificationOf(req))
        : { ok: false as const };
    res.writeHead(verdict.ok ? 204 : 404).end();
    if (verdict.ok && !verdict.sync) options.onChange(verdict.alias);
  });
  server.requestTimeout = 5_000;
  server.headersTimeout = 5_000;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, () => resolve(server));
  });
};
