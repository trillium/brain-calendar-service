// The push-notification receiver, over a real socket on loopback.

import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { verifyNotification } from "./channels.js";
import { startWebhook } from "./webhook.js";

const TOKEN = "k".repeat(64);
const channels = [
  {
    alias: "brain",
    calendarId: "c",
    id: "bcs-brain-1",
    token: TOKEN,
    resourceId: "r1",
    expiration: 0,
  },
];
const good = {
  "x-goog-channel-id": "bcs-brain-1",
  "x-goog-channel-token": TOKEN,
  "x-goog-resource-id": "r1",
  "x-goog-resource-state": "exists",
};

let server: Server | undefined;
afterEach(() => server?.close());

const start = async () => {
  const notified: string[] = [];
  server = await startWebhook({
    host: "127.0.0.1",
    port: 0,
    path: "/brain-calendar/gcal-push",
    verify: (n) => verifyNotification(channels, n),
    onChange: (alias) => notified.push(alias),
  });
  const { port } = server.address() as AddressInfo;
  const send = (init: RequestInit & { path?: string }) =>
    fetch(`http://127.0.0.1:${port}${init.path ?? "/brain-calendar/gcal-push"}`, init).then(
      (r) => r.status,
    );
  return { notified, send };
};

describe("the webhook", () => {
  it("answers a verified notification with 204 and asks for that calendar", async () => {
    const { notified, send } = await start();
    expect(await send({ method: "POST", headers: good })).toBe(204);
    expect(notified).toEqual(["brain"]);
  });

  it("answers Google's sync message without reading anything", async () => {
    const { notified, send } = await start();
    expect(
      await send({ method: "POST", headers: { ...good, "x-goog-resource-state": "sync" } }),
    ).toBe(204);
    expect(notified).toEqual([]);
  });

  it.each([
    ["a GET", { method: "GET", headers: good }],
    ["another path", { method: "POST", headers: good, path: "/other" }],
    ["a wrong token", { method: "POST", headers: { ...good, "x-goog-channel-token": "nope" } }],
    ["no headers", { method: "POST" }],
  ])("answers %s with a bare 404 and does nothing", async (_name, init) => {
    const { notified, send } = await start();
    expect(await send(init as RequestInit)).toBe(404);
    expect(notified).toEqual([]);
  });
});
